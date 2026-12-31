# The usage bar from muse.ai's Settings, as one JSON line. muse-cli has no command for it, so this asks
# the web app the way its settings page does. Run with muse-cli's own Python, which holds its libraries.
import json
import re
from pathlib import Path

from curl_cffi import requests as rq
from muse_cli import cli, gateway

SITE = "https://muse.ai/"
CHUNKS = SITE + "_next/static/immutable/chunks/"
CACHE = Path.home() / ".cache" / "muse-cli" / "jackalope-usage-action"


def get(url, headers=None):
    # A redirect is not followed, so the login is only ever sent to muse.ai.
    return rq.get(url, headers=headers, impersonate="chrome", timeout=20, allow_redirects=False).text


def find_action(head):
    """The id of the web app's subscription request. It changes when muse.ai is redeployed."""
    page = get(SITE, {**head, "Accept": "text/html"})
    for name in set(re.findall(r"immutable/chunks/([A-Za-z0-9_\-.~]+?\.js)", page)):
        found = re.search(r'createServerReference\)\("([0-9a-f]{40,44})"[^)]{0,120}"fetchSubscriptionAction"', get(CHUNKS + name))
        if found:
            return found.group(1)
    return None


def ask(head, action):
    reply = rq.post(SITE, headers={**head, "Accept": "text/x-component", "Content-Type": "text/plain;charset=UTF-8", "Next-Action": action},
                    data=json.dumps([{"includeAgreement": False}]), impersonate="chrome", timeout=20, allow_redirects=False)
    for line in reply.text.splitlines():
        if '"subscription"' in line:
            return json.loads(line.split(":", 1)[1]).get("subscription")
    return None


def main():
    head = gateway._hatch_headers(gateway.load_cookies(cli.load_config()["cookies_file"]))
    cached = CACHE.read_text().strip() if CACHE.is_file() else None
    found = ask(head, cached) if cached else None
    if not found:
        action = find_action(head)
        found = ask(head, action) if action else None
        if found:
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_text(action)
    if found:
        usage = found.get("usage") or {}
        print(json.dumps({"plan": (found.get("tier") or {}).get("name"), "percentUsed": usage.get("percentUsed"),
                          "resetsAt": usage.get("resetsAt"), "note": found.get("statusSubtitle")}))


main()
