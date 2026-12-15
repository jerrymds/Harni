# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |

## Reporting a Vulnerability

We take the security of Harni seriously. If you discover a security vulnerability, please do NOT create a public GitHub issue.

Instead, please report security issues privately via GitHub Security Advisories or by contacting the maintainers directly.

Please include the following details in your report:
- Description of the vulnerability
- Steps or a minimal reproduction script
- Potential impact and affected components
- Any proposed remediation if available

## Security Architecture & Local Boundaries

- **Local Storage & Credentials**: All sensitive tokens and API keys are encrypted with AES-256-GCM using keys derived via PBKDF2/Scrypt on the local host and stored in `~/.harni/harni.db`.
- **Remote Access Protection**: When exposing the backend over a network (`HOST=0.0.0.0`), configuring `AUTH_TOKEN` is strictly required to prevent unauthorized Remote Code Execution (RCE).
- **Workspace Scoping**: File and command tools operate within the declared workspace boundaries (`resolveSafePath`) to protect host filesystems against path traversal.
- **Secret File Protection & Output Redaction (`SecretGuard`)**: `read_file`, `write_file`, and `edit_file` block access to `.env`, `.env.*` (excluding templates like `.env.example`, `.env.sample`, `.env.template`, and `.env.dist`), private keys/certificates (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_ed25519`, etc.), common credential files (`secrets.json`, `credentials.json`, `service-account*.json`, `.npmrc`, etc.), and `.harniignore` rules (with `!pattern` negation support). `list_files` and `search_files` uniformly filter `.gitignore`, `.harniignore`, and secret files. High-risk credentials (`sk-*`, `AIza*`, `ghp_*`, `AKIA*`, `Bearer` tokens, PEM private key blocks, database URLs with passwords, and sensitive environment assignments) are automatically redacted from tool outputs via `redactSecrets()` in `run_command` and `ToolGuardPlugin`.
