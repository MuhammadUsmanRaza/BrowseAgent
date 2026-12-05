import httpx2
import pytest

from app.basic_agent import fetch
from app.basic_agent.fetch import FetchError, PageFetcher

PUBLIC = "93.184.216.34"
HTML = {"content-type": "text/html; charset=utf-8"}


def page(html, **kwargs):
    return lambda request: httpx2.Response(200, html=html, **kwargs)


def make(handler=None, ip=PUBLIC, max_chars=12000):
    resolver = ip if callable(ip) else lambda host: [ip]
    return PageFetcher(max_chars, resolver, httpx2.MockTransport(handler or page("<p>hi</p>")))


@pytest.mark.parametrize(
    "ip",
    ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "169.254.169.254", "0.0.0.0",  # noqa: S104
     "100.64.0.1", "224.0.0.1", "255.255.255.255", "::1"],
)  # fmt: skip
def test_private_addresses_are_blocked(ip):
    requests = []
    with pytest.raises(FetchError, match="private network"):
        make(lambda r: requests.append(r), ip=ip).fetch("https://looks-fine.example/")
    assert requests == []


def test_blocked_if_any_address_is_private():
    with pytest.raises(FetchError, match="private network"):
        make(ip=lambda host: [PUBLIC, "127.0.0.1"]).fetch("https://a.example/")


@pytest.mark.parametrize(
    "url",
    ["file:///etc/passwd", "ftp://a.example/", "javascript:alert(1)", "example.com", "", "http://",
     "https://user:pass@a.example/", "https://a.example:8443/", "http://a.example:22/",
     "http://a.example:99999/", "http://[::1"],
)  # fmt: skip
def test_bad_urls(url):
    with pytest.raises(FetchError):
        make().fetch(url)


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "2130706433", "0x7f.1", "[::1]"])
def test_loopback_spellings_with_the_real_resolver(host):
    with pytest.raises(FetchError):
        PageFetcher(12000, transport=httpx2.MockTransport(page("secret"))).fetch(f"http://{host}/")


def test_redirect_to_private_address_is_blocked():
    def handler(request):
        return httpx2.Response(302, headers={"location": "http://internal.example/admin"})

    fetcher = make(handler, ip=lambda h: ["10.0.0.1" if h == "internal.example" else PUBLIC])
    with pytest.raises(FetchError, match="private network"):
        fetcher.fetch("https://a.example/")


def test_connects_to_the_checked_ip():
    """The name is resolved once; the connection goes to that IP (no DNS rebinding)."""
    seen = []

    def handler(request):
        seen.append(request)
        return httpx2.Response(200, html="<p>hi</p>")

    make(handler).fetch("https://a.example/path?q=1")
    assert str(seen[0].url) == f"https://{PUBLIC}/path?q=1"
    assert seen[0].headers["host"] == "a.example"
    assert seen[0].extensions["sni_hostname"] == "a.example"


def test_redirect_is_followed_and_final_url_reported():
    def handler(request):
        if request.url.path == "/old":
            return httpx2.Response(301, headers={"location": "/new"})
        return httpx2.Response(200, html="<p>hi</p>")

    assert "URL: https://a.example/new" in make(handler).fetch("https://a.example/old")


def test_redirect_loop():
    handler = lambda r: httpx2.Response(302, headers={"location": "/again"})  # noqa: E731
    with pytest.raises(FetchError, match="too many times"):
        make(handler).fetch("https://a.example/")


def test_cookies_are_not_kept():
    seen = []

    def handler(request):
        seen.append(request.headers.get("cookie"))
        return httpx2.Response(200, html="<p>hi</p>", headers={"set-cookie": "id=1"})

    fetcher = make(handler)
    fetcher.fetch("https://a.example/")
    fetcher.fetch("https://a.example/")
    assert seen == [None, None]


@pytest.mark.parametrize(
    ("response", "message"),
    [
        (httpx2.Response(404, html="x"), "HTTP 404"),
        (httpx2.Response(500, html="x"), "HTTP 500"),
        (httpx2.Response(200, content=b"%PDF", headers={"content-type": "application/pdf"}), "pdf"),
        (httpx2.Response(200, content=b"x"), "unknown"),
        (httpx2.Response(200, content=b"", headers=HTML), "empty"),
    ],
)
def test_unusable_responses(response, message):
    with pytest.raises(FetchError, match=message):
        make(lambda r: response).fetch("https://a.example/")


def test_too_large(monkeypatch):
    monkeypatch.setattr(fetch, "MAX_BYTES", 100)
    with pytest.raises(FetchError, match="too large"):
        make(page("x" * 500)).fetch("https://a.example/")


def test_slow_download(monkeypatch):
    monkeypatch.setattr(fetch, "MAX_SECONDS", -1)
    with pytest.raises(FetchError, match="too long"):
        make().fetch("https://a.example/")


@pytest.mark.parametrize("error", [httpx2.ConnectError("x"), httpx2.ReadTimeout("x")])
def test_network_errors(error):
    def handler(request):
        raise error

    with pytest.raises(FetchError):
        make(handler).fetch("https://a.example/")


def test_unknown_host():
    def resolver(host):
        raise OSError("not found")

    with pytest.raises(FetchError, match="could not be found"):
        make(ip=resolver).fetch("https://nope.example/")


def test_text_and_links():
    text = make(
        page("""<title> My  Shop </title><script>var secret=1</script>
        <div>Pro plan</div><div>$49 / month</div>
        <a href="/pricing">Pricing</a><a href="/pricing">Pricing</a>
        <a href="javascript:x()">Bad</a><a href="#top">Top</a><a href="http://[bad">Broken</a>""")
    ).fetch("https://a.example/home")
    assert "TITLE: My Shop" in text
    assert "Pro plan" in text and "$49 / month" in text
    assert "secret" not in text
    assert text.endswith("LINKS:\n- Pricing: https://a.example/pricing")


def test_truncation_is_announced():
    body = "".join(f"<p>Sentence number {i} is here.</p>" for i in range(200))
    text = make(page(f"<article>{body}</article>"), max_chars=500).fetch("https://a.example/")
    assert "[TRUNCATED: page has" in text


def test_hidden_link_count_is_announced():
    text = make(page("".join(f'<a href="/{i}">L{i}</a>' for i in range(70)))).fetch(
        "https://a.example/"
    )
    assert "[10 more links not shown]" in text
