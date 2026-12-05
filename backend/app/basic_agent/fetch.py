"""Downloads a public web page and turns it into plain text plus links.

The URL is chosen by a model that reads untrusted pages, and this code runs on our
server. So a page could try to make us open internal addresses (an "SSRF" attack).
Every URL, including each redirect, must resolve to public IP addresses only.
"""

import ipaddress
import socket
import time
import warnings
from collections.abc import Callable
from urllib.parse import urljoin, urlsplit

import httpx2
import lxml.etree
import lxml.html

with warnings.catch_warnings():
    # urllib3 (used inside trafilatura) warns about SOCKS proxies, which we never use.
    warnings.filterwarnings("ignore", message="SOCKS support")
    import trafilatura

MAX_REDIRECTS = 5
MAX_BYTES = 2_000_000
MAX_LINKS = 60
MAX_SECONDS = 20
USER_AGENT = "BrowseAgent/0.1"


class FetchError(Exception):
    """A problem the model should read, in plain words."""


def resolve(host: str) -> list[str]:
    # IPv4 only: it avoids the many ways an IPv6 address can wrap a private IPv4 one.
    infos = socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM)
    return [info[4][0] for info in infos]


def check_url(url: str, resolver: Callable[[str], list[str]]) -> tuple[httpx2.URL, str]:
    """Returns the parsed URL and one verified public IP to connect to."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise FetchError("That is not a valid URL.") from None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise FetchError("Only full http:// or https:// URLs are allowed.")
    if parts.username or parts.password:
        raise FetchError("URLs containing a username or password are not allowed.")
    if port not in (None, 443 if parts.scheme == "https" else 80):
        raise FetchError("Only the standard web ports are allowed.")
    try:
        # Take the host from httpx2, the library that will use it, not from urlsplit.
        parsed = httpx2.URL(url)
        host = parsed.raw_host.decode("ascii")
        addresses = resolver(host)
    except (OSError, UnicodeError, httpx2.InvalidURL):
        raise FetchError("The website address could not be found.") from None
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global or ip.is_multicast:
            raise FetchError("That address is on a private network and is not allowed.")
    if not addresses:
        raise FetchError("The website address could not be found.")
    return parsed, addresses[0]


class PageFetcher:
    def __init__(self, max_chars: int, resolver=resolve, transport=None):
        self.max_chars = max_chars
        self.resolver = resolver
        # trust_env=False: a proxy from the environment would bypass the IP check.
        self.client = httpx2.Client(transport=transport, trust_env=False, timeout=10)

    def fetch(self, url: str) -> str:
        deadline = time.monotonic() + MAX_SECONDS
        for _ in range(MAX_REDIRECTS + 1):
            parsed, ip = check_url(url, self.resolver)
            host = parsed.raw_host.decode("ascii")
            try:
                # Connect to the IP we just checked. Resolving the name a second time
                # could give a different, private address ("DNS rebinding").
                with self.client.stream(
                    "GET",
                    parsed.copy_with(host=ip),
                    headers={"Host": host, "User-Agent": USER_AGENT, "Accept": "text/html"},
                    extensions={"sni_hostname": host},  # TLS is still verified for the name
                ) as response:
                    self.client.cookies.clear()  # each page is fetched without any session
                    if response.is_redirect:
                        url = urljoin(url, response.headers["location"])
                        continue
                    body = self._read(response, deadline)
            except httpx2.TimeoutException:
                raise FetchError("The website took too long to answer.") from None
            except httpx2.HTTPError as exc:
                raise FetchError(f"Could not load the page ({type(exc).__name__}).") from None
            return self._to_text(url, body)
        raise FetchError("The page redirected too many times.")

    def _read(self, response: httpx2.Response, deadline: float) -> bytes:
        if response.status_code >= 400:
            raise FetchError(f"The website answered with HTTP {response.status_code}.")
        content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
        if content_type not in ("text/html", "application/xhtml+xml", "text/plain"):
            raise FetchError(f"Not a readable web page (type: {content_type or 'unknown'}).")
        body = b""
        for chunk in response.iter_bytes():
            body += chunk
            if len(body) > MAX_BYTES:
                raise FetchError("The page is too large.")
            if time.monotonic() > deadline:
                raise FetchError("The website took too long to answer.")
        return body

    def _to_text(self, url: str, body: bytes) -> str:
        try:
            tree = lxml.html.fromstring(body)
        except (lxml.etree.LxmlError, ValueError):
            raise FetchError("The page is empty or could not be read.") from None

        links: list[str] = []
        for anchor in tree.iter("a"):
            label = " ".join(anchor.text_content().split())[:80]
            href = anchor.get("href") or ""
            if not label or not href or href.startswith(("#", "javascript:", "mailto:")):
                continue
            try:
                line = f"- {label}: {urljoin(url, href)}"
            except ValueError:
                continue
            if line not in links:
                links.append(line)

        title = " ".join((tree.findtext(".//title") or "").split())
        text = trafilatura.extract(body, url=url, include_tables=True, favor_recall=True) or ""
        if len(text) < 200:
            # trafilatura targets articles and can drop lists or price cards.
            for junk in tree.xpath("//script|//style|//noscript|//template"):
                junk.drop_tree()
            text = "\n".join(t for s in tree.itertext() if (t := " ".join(s.split())))
        if len(text) > self.max_chars:
            # Say so, or the model would believe it saw the whole page.
            text = text[: self.max_chars] + f"\n[TRUNCATED: page has {len(text)} characters]"
        link_text = "\n".join(links[:MAX_LINKS]) or "(none)"
        if len(links) > MAX_LINKS:
            link_text += f"\n[{len(links) - MAX_LINKS} more links not shown]"
        return f"URL: {url}\nTITLE: {title}\n\nTEXT:\n{text}\n\nLINKS:\n{link_text}"
