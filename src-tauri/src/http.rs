use serde::{Deserialize, Serialize};
use std::net::IpAddr;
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

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_unspecified()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_documentation()
        }
        IpAddr::V6(v6) => {
            v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

fn validate_http_target(raw_url: &str) -> Result<reqwest::Url, String> {
    let parsed =
        reqwest::Url::parse(raw_url.trim()).map_err(|_| "Invalid request URL.".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials are not allowed.".to_string());
    }

    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("Only http(s) URLs are allowed.".to_string());
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "URL must contain a valid hostname.".to_string())?;
    let host_unbracketed = host.trim_start_matches('[').trim_end_matches(']');

    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err("Requests to private or link-local IP addresses are blocked.".to_string());
        }
        if scheme == "http" && !ip.is_loopback() {
            return Err("Cleartext http:// is only allowed for loopback hosts.".to_string());
        }
    } else if scheme == "http" && !host_unbracketed.eq_ignore_ascii_case("localhost") {
        return Err("Cleartext http:// is only allowed for localhost.".to_string());
    }

    Ok(parsed)
}

#[tauri::command]
pub async fn http_request(input: HttpRequestInput) -> Result<HttpResponseOutput, String> {
    let target_url = validate_http_target(&input.url)?;

    let method = input
        .method
        .unwrap_or_else(|| "GET".to_string())
        .trim()
        .to_uppercase();
    if method != "GET" && method != "POST" {
        return Err("Unsupported HTTP method.".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("SealNet-Desktop/", env!("CARGO_PKG_VERSION")))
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
