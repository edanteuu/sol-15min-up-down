#!/usr/bin/env python3
"""Parameterized GitHub repo helper (read newest repos / create a repo).

Same credential flow as ~/workspace/makefun/github_put.py: a surrogate from
dynamic_credentials.py, swapped for the real credential by the runtime only
on approved requests to api.github.com. Never prints the credential.

Usage:
  github_create_repo.py list [per_page]          # newest repos of the token owner
  github_create_repo.py create <name> [description] [private]
  github_create_repo.py get <owner/repo>         # read one repo (exists? public?)
"""
import json
import sys
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

CONN = "custom.github"
HOSTS = ["api.github.com"]
BASE = "https://api.github.com"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, CONN, allowed_hosts=HOSTS)
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as resp:
            return resp.status, read_json_response(resp), dict(resp.headers)
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode())
        except Exception:
            payload = {"message": "unreadable error body"}
        return e.code, payload, dict(e.headers)


def main():
    mode = sys.argv[1]
    if mode == "list":
        per_page = sys.argv[2] if len(sys.argv) > 2 else "5"
        status, body, _ = call("GET", f"/user/repos?sort=created&direction=desc&per_page={per_page}")
        if status != 200:
            print(json.dumps({"status": status, "detail": body}))
            return
        print(json.dumps([
            {"name": r["name"], "full_name": r["full_name"], "created_at": r["created_at"],
             "private": r["private"], "html_url": r["html_url"]}
            for r in body
        ], indent=2))
        return
    if mode == "get":
        repo = sys.argv[2]
        status, body, _ = call("GET", f"/repos/{repo}")
        print(json.dumps({"status": status, "repo": repo,
                          "html_url": body.get("html_url") if isinstance(body, dict) else None,
                          "default_branch": body.get("default_branch") if isinstance(body, dict) else None,
                          "detail": body.get("message") if isinstance(body, dict) else body}))
        return
    if mode == "create":
        name = sys.argv[2]
        desc = sys.argv[3] if len(sys.argv) > 3 else ""
        private = len(sys.argv) > 4 and sys.argv[4].lower() == "private"
        status, body, _ = call("POST", "/user/repos", {
            "name": name, "description": desc, "private": private,
            "auto_init": False, "has_issues": True, "has_projects": False, "has_wiki": False,
        })
        print(json.dumps({"status": status,
                          "full_name": body.get("full_name") if isinstance(body, dict) else None,
                          "html_url": body.get("html_url") if isinstance(body, dict) else None,
                          "default_branch": body.get("default_branch") if isinstance(body, dict) else None,
                          "detail": body.get("message") if isinstance(body, dict) else body}))
        return
    print("unknown mode; use list | get | create")
    sys.exit(2)


if __name__ == "__main__":
    main()
