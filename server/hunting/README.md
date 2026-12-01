# Job-specific CV and cover letter

In the Hunting CV editor, save the canonical CV and enter a public HTTPS listing URL, job details, or both. The **Tailor CV & letter** action on a discovered job uses its stored listing. Download the two drafts in the editor. Preparing documents does not submit an application.

## Connect GitHub

Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) for your personal account. Choose an expiration. Under **Repository access**, select **Only select repositories** and pick the private projects to include, or select **All repositories**. Use read-only repository metadata access. The feature uses the official [GitHub MCP server](https://github.com/github/github-mcp-server) to read your profile and search up to 250 public and token-accessible private repositories you own, excluding forks and archived repositories. It uses their descriptions, languages and topics to match projects to a job.

Set `GITHUB_MCP_TOKEN` in the Orion server's private environment (or `server/.env` when launching from that directory) and restart the server. Keep the token on the server. Renew it when it expires.

## CLI models

Set `ORION_CODEX_CLI` to the signed-in Codex executable on the Orion host and restart Orion. Use the same ChatGPT account as the gateway’s Codex runtime. Orion refreshes the OpenAI choices at gateway connection and every 15 minutes. It checks the CLI output against its recent account cache before applying additions or removals. A failed refresh leaves the last working configuration available.

The CV editor prefers `openai/gpt-6.1-terra`. Set `ORION_CV_EDITOR_MODEL` to choose another model. With sync enabled, an unavailable preference uses the CLI’s highest-priority visible model. The next CV request uses the preferred model once it appears. Without sync, the configured model must be enabled in the gateway.

## Original document layout

Text and Markdown copies retain line structure. Word copies edit existing runs inside the saved DOCX. Older Word uploads retained only extracted text and need a one-time re-upload and save of the original file. PDF copies edit text in place using the source font and positions. A replacement that cannot fit is returned for revision. If the saved layout cannot be edited, the request reports an error.

Word and PDF require Python 3. For PDF support, from the server directory run:

```sh
python3 -m venv data/cv-layout-venv
data/cv-layout-venv/bin/pip install -r hunting/cv-layout-requirements.txt
```

Orion detects this environment automatically. For a different location, set `ORION_CV_PYTHON` to the absolute path of its Python executable.
