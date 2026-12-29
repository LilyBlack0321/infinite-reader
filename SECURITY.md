# Security Policy / 安全政策

English · [中文](#安全漏洞报告)

## Reporting a Vulnerability

Please do **not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, please report them privately using one of the following channels:

1. **GitHub Security Advisories** (preferred): open a private advisory under the **Security** tab of [`dracohu2025-cloud/infinite-reader`](https://github.com/dracohu2025-cloud/infinite-reader/security/advisories/new).
2. **Email**: send details to `support@ereader.space` with the subject prefix `[Security]`.

Please include:
- A clear description of the issue and potential impact
- Steps to reproduce, proof-of-concept, or affected files/endpoints
- Any suggested remediation if known

We aim to acknowledge reports within **3 business days** and coordinate a fix and disclosure timeline with you.

## Supported Versions

Security fixes are applied to the latest commit on `main` (and the hosted service at [`ereader.space`](https://ereader.space)).

## Scope Notes

- Authentication, session handling, OAuth/PKCE, CSRF checks, and per-user data isolation in `worker/src/`
- R2 object key scoping, D1 query parameterization, and rate limiting
- Untrusted EPUB/PDF parsing, Markdown/HTML sanitization, and `dsh-plugin` proxy isolation
- Out of scope: denial-of-service against the hosted demo, social engineering, or issues requiring a compromised browser/OS

---

## 安全漏洞报告

请**不要**通过公开的 GitHub Issue 或 Pull Request 报告安全漏洞。请优先使用以下私密渠道联系我们：

1. **GitHub 安全公告**（推荐）：在仓库 **Security** 标签页提交[私密漏洞报告](https://github.com/dracohu2025-cloud/infinite-reader/security/advisories/new)。
2. **邮件**：发送至 `support@ereader.space`，邮件标题请以 `[Security]` 开头。

报告时请尽量包含：问题说明与潜在影响、复现步骤或受影响的文件/接口，以及（如有）建议的修复方式。我们力争在 **3 个工作日内**响应并与你确认修复与披露节奏。

安全修复仅针对 `main` 分支的最新版本及线上服务 [`ereader.space`](https://ereader.space)。
