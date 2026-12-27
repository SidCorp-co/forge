//! Which addresses a sign-in may dial, mirroring core's rule (`lib/public-egress.ts`): the host is
//! resolved once, every answer must be public, and the client is pinned to those answers (ISS-2292).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use reqwest::{ClientBuilder, Url};

/// What a sign-in may reach. `loopback` is off outside the tests, whose stubs listen on this box.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Reach {
    pub(crate) loopback: bool,
}

/// A project-configured address is reached over public addresses only.
pub(crate) const PUBLIC_ONLY: Reach = Reach { loopback: false };

const NOT_PUBLIC_V4: [(Ipv4Addr, u32); 14] = [
    (Ipv4Addr::new(0, 0, 0, 0), 8),
    (Ipv4Addr::new(10, 0, 0, 0), 8),
    (Ipv4Addr::new(100, 64, 0, 0), 10),
    (Ipv4Addr::new(127, 0, 0, 0), 8),
    (Ipv4Addr::new(169, 254, 0, 0), 16),
    (Ipv4Addr::new(172, 16, 0, 0), 12),
    (Ipv4Addr::new(192, 0, 0, 0), 24),
    (Ipv4Addr::new(192, 0, 2, 0), 24),
    (Ipv4Addr::new(192, 168, 0, 0), 16),
    (Ipv4Addr::new(198, 18, 0, 0), 15),
    (Ipv4Addr::new(198, 51, 100, 0), 24),
    (Ipv4Addr::new(203, 0, 113, 0), 24),
    (Ipv4Addr::new(224, 0, 0, 0), 4),
    (Ipv4Addr::new(240, 0, 0, 0), 4),
];

const NOT_PUBLIC_V6: [(Ipv6Addr, u32); 8] = [
    (Ipv6Addr::UNSPECIFIED, 128),
    (Ipv6Addr::LOCALHOST, 128),
    (Ipv6Addr::new(0x64, 0xff9b, 0, 0, 0, 0, 0, 0), 96),
    (Ipv6Addr::new(0x100, 0, 0, 0, 0, 0, 0, 0), 64),
    (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7),
    (Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10),
    (Ipv6Addr::new(0xff00, 0, 0, 0, 0, 0, 0, 0), 8),
];

fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(a) => !NOT_PUBLIC_V4
            .iter()
            .any(|(net, bits)| (u32::from(a) ^ u32::from(*net)) >> (32 - bits) == 0),
        IpAddr::V6(a) => match a.to_ipv4_mapped() {
            Some(mapped) => is_public(IpAddr::V4(mapped)),
            None => !NOT_PUBLIC_V6
                .iter()
                .any(|(net, bits)| (u128::from(a) ^ u128::from(*net)) >> (128 - bits) == 0),
        },
    }
}

impl Reach {
    fn admits(self, address: IpAddr) -> bool {
        let address = address.to_canonical();
        is_public(address) || (self.loopback && address.is_loopback())
    }
}

/// `builder` pinned to the addresses `url`'s host was checked at, or the line refusing the host.
/// No proxy is used: one would resolve the name again, out of this check's sight.
pub(crate) async fn pinned(
    builder: ClientBuilder,
    url: &Url,
    reach: Reach,
) -> Result<ClientBuilder, String> {
    let host = url.host_str().ok_or("the address names no host")?;
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let port = url.port_or_known_default().unwrap_or(443);
    let literal = bare.parse::<IpAddr>().ok();
    let answers: Vec<SocketAddr> = match literal {
        Some(address) => vec![SocketAddr::new(address, port)],
        None => tokio::net::lookup_host((bare, port))
            .await
            .map(Iterator::collect)
            .unwrap_or_default(),
    };
    if answers.is_empty() {
        return Err(format!("{host} does not resolve"));
    }
    if let Some(inside) = answers.iter().find(|a| !reach.admits(a.ip())) {
        return Err(format!(
            "{host} resolves to {}, which is not a public address; a password is sent only to a \
             public address",
            inside.ip()
        ));
    }
    let builder = builder.no_proxy();
    Ok(match literal {
        Some(_) => builder,
        None => builder.resolve_to_addrs(host, &answers),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_is_what_core_calls_public() {
        for inside in [
            "0.0.0.0",
            "10.1.2.3",
            "100.64.0.1",
            "127.9.9.9",
            "172.31.255.1",
            "192.168.0.1",
            "198.19.0.1",
            "224.0.0.1",
            "::1",
            "::",
            "fe80::1",
            "fd12::1",
            "64:ff9b::a00:1",
            "::ffff:10.0.0.1",
        ] {
            assert!(!is_public(inside.parse().unwrap()), "{inside}");
        }
        for outside in ["1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111"] {
            assert!(is_public(outside.parse().unwrap()), "{outside}");
        }
    }

    #[tokio::test]
    async fn a_public_address_is_admitted_and_an_inside_one_refused() {
        let at = |u: &str| {
            let url = Url::parse(u).unwrap();
            async move { pinned(reqwest::Client::builder(), &url, PUBLIC_ONLY).await }
        };
        assert!(at("https://1.1.1.1/x").await.is_ok());
        assert!(at("https://[::1]/x").await.is_err());
    }
}
