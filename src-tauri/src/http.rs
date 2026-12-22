use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

static SHARED_HTTP_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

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

fn filter_and_sort_addrs(
    host_unbracketed: &str,
    mut addrs: Vec<SocketAddr>,
) -> Result<Vec<SocketAddr>, String> {
    if addrs.is_empty() {
        return Err(format!(
            "Hostname '{host_unbracketed}' resolved to zero addresses."
        ));
    }

    let is_explicit_localhost = host_unbracketed.eq_ignore_ascii_case("localhost");
    for addr in &addrs {
        if is_disallowed_ip(addr.ip(), is_explicit_localhost) {
            return Err(format!(
                "Resolved target IP '{}' for host '{host_unbracketed}' is blocked.",
                addr.ip()
            ));
        }
    }

    // Prefer IPv4 addresses first so broken/slow IPv6 AAAA routes do not cause 12s timeouts.
    addrs.sort_by_key(|a| if a.is_ipv4() { 0u8 } else { 1u8 });
    Ok(addrs)
}

#[derive(Debug)]
struct SafeDnsResolver;

impl reqwest::dns::Resolve for SafeDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().trim_start_matches('[').trim_end_matches(']').to_string();
        Box::pin(async move {
            let iter = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| {
                    Box::new(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        format!("Failed resolving target hostname '{host}': {e}"),
                    )) as Box<dyn std::error::Error + Send + Sync>
                })?;
            let validated = filter_and_sort_addrs(&host, iter.collect()).map_err(|msg| {
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    msg,
                )) as Box<dyn std::error::Error + Send + Sync>
            })?;
            let addrs: reqwest::dns::Addrs = Box::new(validated.into_iter());
            Ok(addrs)
        })
    }
}

fn shared_http_client() -> Result<&'static reqwest::Client, String> {
    let res = SHARED_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .pool_idle_timeout(Duration::from_secs(60))
            .pool_max_idle_per_host(8)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("SealNet-Desktop/1.0.5")
            .dns_resolver(Arc::new(SafeDnsResolver))
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))
    });
    match res {
        Ok(client) => Ok(client),
        Err(err) => Err(err.clone()),
    }
}

async fn validate_http_target(raw_url: &str) -> Result<reqwest::Url, String> {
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
    let _port = parsed
        .port_or_known_default()
        .ok_or_else(|| "URL must resolve to a valid port.".to_string())?;

    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_disallowed_ip(ip, true) {
            return Err("Requests to private or link-local IP addresses are blocked.".to_string());
        }
        if scheme == "http" && !ip.is_loopback() {
            return Err("Cleartext http:// is only allowed for loopback hosts.".to_string());
        }
        return Ok(parsed);
    }

    let is_explicit_localhost = host_unbracketed.eq_ignore_ascii_case("localhost");
    if scheme == "http" && !is_explicit_localhost {
        return Err("Cleartext http:// is only allowed for localhost.".to_string());
    }

    Ok(parsed)
}

#[tauri::command]
pub async fn http_request(input: HttpRequestInput) -> Result<HttpResponseOutput, String> {
    let target_url = validate_http_target(&input.url).await?;

    let method = input
        .method
        .unwrap_or_else(|| "GET".to_string())
        .trim()
        .to_uppercase();
    if method != "GET" && method != "POST" {
        return Err("Unsupported HTTP method.".to_string());
    }

    let host_label = target_url
        .host_str()
        .unwrap_or("unknown-host")
        .to_string();
    let client = shared_http_client()?;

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

    let res = req.send().await.map_err(|e| {
        if e.is_timeout() {
            format!("Request to {host_label} timed out: {e}")
        } else if e.is_connect() {
            format!("Connection to {host_label} failed: {e}")
        } else {
            format!("Request to {host_label} failed: {e}")
        }
    })?;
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
        .map_err(|e| format!("Failed reading response body from {host_label}: {e}"))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("Response exceeds maximum allowed payload size.".to_string());
    }
    let body = String::from_utf8_lossy(&bytes).into_owned();

    Ok(HttpResponseOutput { status, ok, body })
}

#[cfg(test)]
mod tests {
    use super::{filter_and_sort_addrs, validate_http_target};
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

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

    #[test]
    fn safe_dns_resolver_prefers_ipv4_and_blocks_disallowed_ips() {
        let ipv6_cf = SocketAddr::new(
            IpAddr::V6("2606:4700:3034::6815:481f".parse::<Ipv6Addr>().unwrap()),
            443,
        );
        let ipv4_cf = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(104, 21, 72, 31)), 443);

        let sorted = filter_and_sort_addrs("explorer.sealnetchain.tech", vec![ipv6_cf, ipv4_cf])
            .expect("public Cloudflare IPs should pass validation");
        assert_eq!(sorted, vec![ipv4_cf, ipv6_cf]);

        let private_v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)), 443);
        assert!(filter_and_sort_addrs("rebind.example.com", vec![ipv4_cf, private_v4]).is_err());

        let link_local_v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)), 80);
        assert!(filter_and_sort_addrs("meta.example.com", vec![link_local_v4]).is_err());

        let cgnat_v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 5)), 443);
        assert!(filter_and_sort_addrs("cgnat.example.com", vec![cgnat_v4]).is_err());

        let loopback_v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)), 443);
        assert!(filter_and_sort_addrs("evil.example.com", vec![loopback_v4]).is_err());
        assert!(filter_and_sort_addrs("localhost", vec![loopback_v4]).is_ok());

        let mapped_v6 = SocketAddr::new(
            IpAddr::V6("::ffff:10.0.0.5".parse::<Ipv6Addr>().unwrap()),
            443,
        );
        assert!(filter_and_sort_addrs("mapped.example.com", vec![mapped_v6]).is_err());
    }
}
