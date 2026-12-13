use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestInput {
    pub url: String,
    pub method: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponseOutput {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

fn is_disallowed_ipv4(v4: Ipv4Addr) -> bool {
    let oct = v4.octets();
    let is_cgnat = oct[0] == 100 && (oct[1] & 0b1100_0000 == 64);
    let is_ietf_protocol = oct[0] == 192 && oct[1] == 0 && oct[2] == 0;
    let is_benchmark = oct[0] == 198 && (oct[1] == 18 || oct[1] == 19);
    let is_reserved_240 = oct[0] >= 240;

    v4.is_unspecified()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_multicast()
        || v4.is_broadcast()
        || v4.is_documentation()
        || is_cgnat
        || is_ietf_protocol
        || is_benchmark
        || is_reserved_240
}

fn is_disallowed_ip(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback() {
                return !allow_loopback;
            }
            is_disallowed_ipv4(v4)
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return !allow_loopback;
            }
            if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                if mapped_v4.is_loopback() {
                    return !allow_loopback;
                }
                return is_disallowed_ipv4(mapped_v4);
            }
            v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

async fn validate_http_target(
    raw_url: &str,
) -> Result<(reqwest::Url, Option<(String, Vec<SocketAddr>)>), String> {
    let parsed =
        reqwest::Url::parse(raw_url.trim()).map_err(|_| "Invalid request URL.".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials are not allowed.".to_string());
    }

    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("Only http(s) URLs are allowed.".to_string());
    }

    let host_unbracketed = parsed
        .host_str()
        .ok_or_else(|| "URL must contain a valid hostname.".to_string())?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "URL must resolve to a valid port.".to_string())?;

    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_disallowed_ip(ip, true) {
            return Err("Requests to private or link-local IP addresses are blocked.".to_string());
        }
        if scheme == "http" && !ip.is_loopback() {
            return Err("Cleartext http:// is only allowed for loopback hosts.".to_string());
        }
        return Ok((parsed, None));
    }

    let is_explicit_localhost = host_unbracketed.eq_ignore_ascii_case("localhost");
    if scheme == "http" && !is_explicit_localhost {
        return Err("Cleartext http:// is only allowed for localhost.".to_string());
    }

    let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host_unbracketed.as_str(), port))
        .await
        .map_err(|e| format!("Failed resolving target hostname '{host_unbracketed}': {e}"))?
        .collect();

    if resolved.is_empty() {
        return Err(format!("Hostname '{host_unbracketed}' resolved to zero addresses."));
    }

    for addr in &resolved {
        if is_disallowed_ip(addr.ip(), is_explicit_localhost) {
            return Err(format!(
                "Resolved target IP '{}' for host '{host_unbracketed}' is blocked.",
                addr.ip()
            ));
        }
    }

    Ok((parsed, Some((host_unbracketed, resolved))))
}

#[tauri::command]
pub async fn http_request(input: HttpRequestInput) -> Result<HttpResponseOutput, String> {
    let (target_url, resolved_pin) = validate_http_target(&input.url).await?;

    let method = input
        .method
        .unwrap_or_else(|| "GET".to_string())
        .trim()
        .to_uppercase();
    if method != "GET" && method != "POST" {
        return Err("Unsupported HTTP method.".to_string());
    }

    let mut client_builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("SealNet-Desktop/", env!("CARGO_PKG_VERSION")));

    if let Some((host, addrs)) = resolved_pin {
        client_builder = client_builder.resolve_to_addrs(&host, &addrs);
    }

    let client = client_builder
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let req = if method == "POST" {
        let mut builder = client
            .post(target_url)
            .header("Content-Type", "application/json");
        if let Some(b) = input.body {
            builder = builder.body(b);
        }
        builder
    } else {
        client.get(target_url)
    };

    let res = req
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    let status = res.status().as_u16();
    let ok = res.status().is_success();
    if res
        .content_length()
        .is_some_and(|len| len as usize > MAX_RESPONSE_BYTES)
    {
        return Err("Response exceeds maximum allowed payload size.".to_string());
    }
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("Failed reading response body: {e}"))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("Response exceeds maximum allowed payload size.".to_string());
    }
    let body = String::from_utf8_lossy(&bytes).into_owned();

    Ok(HttpResponseOutput { status, ok, body })
}

#[cfg(test)]
mod tests {
    use super::validate_http_target;

    #[test]
    fn allows_localhost_and_loopback_blocks_private_and_link_local() {
        tauri::async_runtime::block_on(async {
            assert!(validate_http_target("http://127.0.0.1:4014/status")
                .await
                .is_ok());
            assert!(validate_http_target("http://localhost:5000")
                .await
                .is_ok());

            for blocked in [
                "http://example.com/",
                "https://169.254.169.254/latest/meta-data/",
                "https://10.0.0.1/admin",
                "https://192.168.1.1/",
                "https://172.16.0.1/",
                "https://100.64.0.1/",
                "https://[::ffff:169.254.169.254]/",
                "https://[fe80::1]/",
                "https://[fc00::1]/",
            ] {
                assert!(
                    validate_http_target(blocked).await.is_err(),
                    "expected '{blocked}' to be blocked"
                );
            }
        });
    }
}
