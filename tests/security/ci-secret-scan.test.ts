import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// P6 compensating control: the CI secret scan runs an official gitleaks release, pinned by version and SHA-256,
// verified before it runs, over the whole history, and never prints matched content in the public log.
const ci = readFileSync(".github/workflows/ci.yml", "utf8").replace(/\r\n/g, "\n");
const start = ci.indexOf("\n  secret-scan:\n");
const job = ci.slice(start, ci.indexOf("\n  test-and-build:\n"));

describe("CI secret scan (gitleaks)", () => {
  it("exists, with read-only permissions and a SHA-pinned checkout of the whole history", () => {
    expect(start).toBeGreaterThan(0);
    expect(job).toMatch(/\n {4}permissions:\n {6}contents: read\n/);
    expect(job).toContain("uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262");
    expect(job).toContain("fetch-depth: 0");
    expect(job).toContain("persist-credentials: false");
  });

  it("downloads the official release only, pinned by version and digest, and checks the digest before extraction", () => {
    expect(job).toMatch(/GITLEAKS_VERSION: 8\.30\.1\n/);
    expect(job).toMatch(/GITLEAKS_SHA256: [0-9a-f]{64}\n/);
    expect(job).toContain(`"https://github.com/gitleaks/gitleaks/releases/download/v\${GITLEAKS_VERSION}/\${archive}"`);
    const check = job.indexOf("sha256sum -c -");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(job.indexOf("tar -xzf"));
    expect(job.indexOf("tar -xzf")).toBeLessThan(job.indexOf(`"$RUNNER_TEMP/gitleaks" git`));
  });

  it("redacts, and prints only counts, rules, files and commits; any finding fails the job", () => {
    expect(job).toContain("--redact");
    expect(job).not.toMatch(/--verbose|-v\b/);
    expect(job).toContain(`jq -r '.[] | "\\(.RuleID) \\(.File) \\(.Commit[0:7])"'`);
    expect(job).not.toMatch(/\.(Secret|Match|Line)\b/);
    expect(job).toMatch(/if \[ "\$count" != "0" \]; then[\s\S]*exit 1/);
  });

  it("inline allow comments and a config in the checkout do not silence the scan, and every run proves it on a canary", () => {
    expect(job).toContain(`--config "$RUNNER_TEMP/gitleaks.toml"`);
    expect(job).toContain("--ignore-gitleaks-allow");
    expect(job).toContain("# gitleaks:allow");
    expect(job).toContain(`"$canary/.gitleaks.toml"`);
    const canary = job.indexOf(`scan "$canary"`);
    expect(canary).toBeGreaterThan(0);
    expect(canary).toBeLessThan(job.indexOf(`scan . "$RUNNER_TEMP/gitleaks.json"`));
    expect(job).toMatch(/\[ "\$\(jq 'length' "\$RUNNER_TEMP\/canary\.json"\)" = "0" \]; then[\s\S]*?exit 1/);
  });

  it("a pull request's own ignore entries never apply to its own scan: the trusted file is the base branch's", () => {
    // Every scan replaces the scanned directory's ignore file with the trusted one, and passes it explicitly.
    expect(job).toContain(`scan() { cp "$3" "$1/.gitleaksignore"; "$RUNNER_TEMP/gitleaks" git --config "$RUNNER_TEMP/gitleaks.toml" --gitleaks-ignore-path "$3" `);
    const pr = job.indexOf(`if [ "$GITHUB_EVENT_NAME" = "pull_request" ]; then`);
    expect(pr).toBeGreaterThan(0);
    expect(job.indexOf(`git show "origin/$GITHUB_BASE_REF:.gitleaksignore" > "$trusted"`)).toBeGreaterThan(pr);
    expect(job).toContain(`scan . "$RUNNER_TEMP/gitleaks.json" "$trusted"`);
    // The canary plants an ignore entry for its own token, as a pull request could, and must still be found.
    expect(job).toContain(`> "$canary/.gitleaksignore"`);
    expect(job).toContain(`scan "$canary" "$RUNNER_TEMP/canary.json" "$RUNNER_TEMP/empty.gitleaksignore"`);
    // No GitHub expression reaches the shell: the base ref comes from the runner's environment.
    expect(job).not.toContain("${{");
  });

  it("a failed check stops the job, and a report only ever reaches jq", () => {
    expect(job).toContain("set -euo pipefail");
    expect(job).toMatch(/\| sha256sum -c -\n/);
    expect(job).not.toContain("|| true");
    for (const line of job.split("\n").filter((l) => /\.json/.test(l) && !l.includes("uses:")))
      expect(line, line).toMatch(/\bjq\b|scan (\.|"\$canary") "\$RUNNER_TEMP/);
  });

  it("the ignore file holds reviewed fingerprints only, each with its reason", () => {
    const lines = readFileSync(".gitleaksignore", "utf8").replace(/\r\n/g, "\n").split("\n").filter(Boolean);
    const entries = lines.filter((l) => !l.startsWith("#"));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry).toMatch(/^[0-9a-f]{40}:[^:]+:[a-z0-9-]+:\d+$/);
    expect(lines.filter((l) => l.startsWith("#")).length).toBeGreaterThan(entries.length);
  });
  it("both scans refuse written PostgreSQL and SQL passwords, with no excluded path, and each run proves both rules", () => {
    const trusted = readFileSync(".github/workflows/secret-scan-trusted.yml", "utf8").replace(/\r\n/g, "\n");
    const config = (text: string) => text.slice(text.indexOf("cat > \"$RUNNER_TEMP/gitleaks.toml\" <<'TOML'"), text.indexOf("        TOML\n"));
    expect(config(job).length).toBeGreaterThan(100);
    expect(config(trusted)).toBe(config(job)); // the same rules in both scans
    for (const id of ["postgres-uri-password", "sql-role-password"]) {
      expect(config(job)).toContain(`id = "${id}"`);
      for (const text of [job, trusted]) expect(text).toContain("for rule in postgres-uri-password sql-role-password; do");
    }
    expect(config(job)).toContain("useDefault = true");
    // A real leak in tests/ must be seen: no excluded path or stopword. The only exception is a variable reference,
    // matched against the whole captured value, never against a file.
    expect(config(job)).not.toMatch(/paths\s*=|stopwords|^\s*\[allowlist\]|^\s*\[\[allowlists\]\]/im);
    expect(config(job).match(/\[\[rules\.allowlists\]\]/g)).toHaveLength(2);
    expect(config(job).match(/regexTarget = "secret"/g)).toHaveLength(2);
    expect(config(job)).toContain(String.raw`regexes = ['''^(?:\$\{[^{}\s]+\}|\$[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_.]*\})$''']`);
    for (const text of [job, trusted]) {
      expect(text).toContain(String.raw`"a\$$(openssl rand -hex 12)"`); // a literal containing "$" must be reported
      expect(text).toContain(`> "$canary/b.txt"`);
      expect(text).toContain(`> "$canary/c.txt"`); // variable references must not be
      expect(text).toContain(`length' "$RUNNER_TEMP/canary.json")" != "1" ]; then`);
    }
  });
});
