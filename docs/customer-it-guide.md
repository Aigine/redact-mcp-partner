# Redact in your AI assistant – guide for IT

This guide applies to **version 1.4.0** of the Redact MCP server.

> **For the provider (remove before sending):** Replace every bracketed placeholder, for example [PROVIDER] and [PROVIDER DOMAIN], with your own details. Also replace the name "Redact" throughout if the service has another name with you.

## About this guide

This is how your organisation makes Redact available in Claude, ChatGPT, Microsoft 365 Copilot, Gemini Enterprise and Mistral Le Chat. An administrator adds Redact once for the whole organisation, and users can then mask documents directly in their AI assistant.

The guide is written for whoever administers the AI assistant in your organisation. Follow the chapter for your platform; the sections on use, troubleshooting and a leaked address apply to all.

[PROVIDER] has given you a **unique address to Redact** for your organisation, for example `https://[PROVIDER DOMAIN]/mcp/k/…`. The address works as a key: it links all use to your subscription, and no user needs to sign in.

If your organisation runs Redact on its own premises, your own IT department plays the part of [PROVIDER] in this guide: it creates the address with the server's `tenants.js` tool.

**Treat the address like a password.** Enter it only in the AI assistant's administration, not in emails, chats or documents that many people can read. If it has been spread anyway, see the section on a leaked address at the end.

## Overview

| Platform | Who adds Redact | Where | Plan required |
| --- | --- | --- | --- |
| Claude | Owner | Organization settings, Connectors | Team or Enterprise |
| ChatGPT | Admin or owner | Workspace settings, Apps | Business, Enterprise or Edu |
| Microsoft 365 Copilot | Agent maker and Microsoft 365 admin | Copilot Studio and Microsoft 365 admin center | Microsoft 365 Copilot |
| Gemini Enterprise | Gemini Enterprise admin | Google Cloud console, Gemini Enterprise | Gemini Enterprise |
| Mistral Le Chat | Admin | Le Chat, Connectors | Le Chat for organisations |

In Claude, ChatGPT and Le Chat, pasting the address is enough. In Copilot and Gemini Enterprise there is more work for IT.

## Claude

Done by an Owner in a Team or Enterprise organisation.

1. Sign in to claude.ai as an Owner and go to **Organization settings** and **Connectors**.
2. Choose **Add**, then **Custom** and **Web**.
3. Enter the name **Redact** and your unique address as the server URL, with the full path.
4. Leave the OAuth fields under **Advanced settings** empty, since the key is already in the address. Choose **Add**.

Users then find Redact in their list of connectors, labelled **Custom**, and click **Connect** once.

Source: [Get started with custom connectors using remote MCP – Claude Help Center](https://support.claude.com/en/articles/11175166)

## ChatGPT

Done by an admin or owner in a Business, Enterprise or Edu workspace.

1. Turn on developer mode: **Workspace Settings**, **Permissions & Roles**, **Connected Data** and **Developer mode / Create custom MCP connectors**.
2. Go to **Workspace settings**, **Apps** and **Create**, and choose to add a custom MCP server.
3. Enter the name **Redact**, a short description and your unique address. Choose no authentication.
4. Test the app, then publish it to the workspace.

After publishing, Redact appears for users under Apps, labelled **custom**. On Enterprise and Edu you can use role-based access to choose who may use it.

Source: [Connecting custom MCP servers in ChatGPT – OpenAI Help Center](https://help.openai.com/en/articles/12584461)

## Microsoft 365 Copilot

In Copilot, IT builds an agent in Copilot Studio with Redact as a tool and makes it available to users. This requires permission to create agents in a Copilot Studio environment, a Microsoft 365 admin who approves the agent, and Microsoft 365 Copilot for the users. Allow about half an hour, plus the wait for approval.

### Step 1: Create the agent and add Redact

1. Sign in to [Copilot Studio](https://copilotstudio.microsoft.com) and choose the environment for the agent.
2. Create a new agent, for example named **Redact – document masking**. In the agent's instructions, write that it should use Redact when the user wants to mask, de-identify or anonymise a document.
3. Open the agent's **Tools** page and choose **Add a tool**, then **New tool**.
4. Choose **Model Context Protocol**. The wizard for adding an MCP server opens.
5. Fill in:
   - **Server name:** Redact
   - **Server description:** Masks personal data and confidential information in documents (PDF, Word, PowerPoint, images) before they are shared or sent on.
   - **Server URL:** your unique address from [PROVIDER], including the full path.
6. Choose **None** as authentication; the key is already in the address. Then choose **Create**.
7. Create a new connection when the **Add tool** dialog appears, and choose **Add and configure**.

The agent now has Redact as a tool, and Redact's three functions (upload, masking and fetching a reviewed document) are listed under it. The description from step 5 helps Copilot decide when to use the tool, so keep it.

Source: [Connect your agent to an existing MCP server – Microsoft Learn](https://learn.microsoft.com/microsoft-copilot-studio/mcp-add-existing-server-to-agent)

### Step 2: Test the agent

1. In the Copilot Studio test panel, type: "I want to mask personal data in a document."
2. The agent should reply with a link for uploading the document. Open the link and upload a test document without real personal data.
3. Choose the policy (personal data, secrecy or both) and whether to review the result before the masks are burned in.
4. Check that you get back a link to the masked document and that it opens.

Does the agent answer without using Redact? Check that the tool is turned on under **Tools** and that the agent's instructions mention masking.

### Step 3: Publish to Microsoft 365 Copilot and Teams

1. Choose **Publish** in the agent and confirm. The agent must be published at least once before it can be connected to a channel.
2. Go to **Channels** and choose **Teams and Microsoft 365 Copilot**.
3. Check that **Make agent available in Microsoft 365 Copilot** is ticked. Otherwise the agent only appears in Teams.
4. Under **Availability options**, choose **Show to everyone in my org** (or specific groups), then **Submit for admin approval**.

The agent is now sent to the admin for approval. For later changes, publishing the agent again in Copilot Studio is enough.

Source: [Connect and configure an agent for Teams and Microsoft 365 Copilot – Microsoft Learn](https://learn.microsoft.com/microsoft-copilot-studio/publication-add-bot-to-microsoft-teams)

### Step 4: Approve and deploy the agent

This step is done by a Microsoft 365 admin.

1. Open [Microsoft 365 admin center](https://admin.microsoft.com) and go to **Agents** (Copilot Control System). The agent is among the pending requests.
2. Review and approve the agent.
3. Choose who gets it: the whole organisation or specific users and groups.

After approval, users find the agent under **Built by your org** in the agent store in Microsoft 365 Copilot and Teams.

Source: [Manage agent requests in Microsoft 365 admin center – Microsoft Learn](https://learn.microsoft.com/microsoft-365/admin/manage/agent-requests)

## Gemini Enterprise

Done by an administrator with the Gemini Enterprise Admin or Discovery Engine Editor role in Google Cloud.

1. Check that the organisation policy **Disable custom MCP server connector for Gemini Enterprise** is not enforced for the project. Otherwise it blocks custom MCP servers.
2. Open Gemini Enterprise in the Google Cloud console, then your app. Go to **Connected data stores** and choose **New data store**.
3. Search for **Custom MCP Server** and choose **Add MCP server**.
4. Enter your unique address as **MCP Server URL** and **Redact** as the name of the data connector. Choose **Create**.
5. Go to **Actions**, reload the tools and turn on Redact's three tools. No tools are turned on by default.

Google's examples show OAuth as authentication. If the wizard does not let you choose "no authentication", contact [PROVIDER SUPPORT] before going further.

Source: [Set up your custom MCP server data store – Google Cloud](https://docs.cloud.google.com/gemini/enterprise/docs/connectors/custom-mcp-server/set-up-custom-mcp-server)

## Mistral Le Chat

Done by an admin in your Le Chat organisation.

1. Open the side panel in Le Chat, choose **Intelligence** (may be called **Context**) and **Connectors**.
2. Choose **Add Connector** and the **Custom MCP Connector** tab.
3. Enter **Redact** as the name (no spaces) and your unique address as the server URL. Choose **Connect**.

The connector then appears in the organisation's list. Users turn it on in the chat with the tools button below the input box.

Source: [Configuring a custom connector – Mistral Help Center](https://help.mistral.ai/en/articles/393572-configuring-a-custom-connector)

## Other tools

Coding tools such as Cursor, Visual Studio Code and Claude Code add MCP servers per user, in the tool's own configuration. Every such user then sees the address. Share it only with people who should be able to use your subscription, and change the address if someone leaves.

## Using Redact

The user asks the AI assistant to mask a document. In Claude and ChatGPT an upload box appears directly in the chat; in other tools the assistant replies with an upload link. The document goes directly to Redact and never passes through the AI assistant. When masking is done, the user gets a link to the masked document, or to a review view if they chose to review first.

If the user has already said in the chat what to mask and whether to review, the upload box does not ask again: masking starts as soon as the file is dropped. The choices are shown on one line in the box and can be changed with the pencil button.

The upload box and upload page are shown in Swedish, Finnish or English: the AI assistant picks the language the user writes in.

The masked document is a PDF with the masks burned in; they cannot be removed. Documents are deleted from Redact after processing.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| The platform cannot connect to the server | Check that the full address is pasted, with `https://` and the full path. |
| The connection is refused | The address may have been changed or disabled. Contact [PROVIDER]. |
| Users cannot see Redact | Check that the connection is published or approved for the whole organisation, or for the right groups. |
| The assistant does not use Redact | Check that the tool is turned on in the chat and ask explicitly for masking. In Copilot: mention masking in the agent's instructions. |
| ChatGPT shows "Couldn't open …" instead of the upload box | Click **Retry**, or start a new chat. If that does not help, refresh the connection in ChatGPT's settings (or remove it and add it again). |
| The assistant uses Redact but no upload box appears (Claude) | Start a new chat. If that does not help, remove the connection and add it again. Claude can remember an earlier failed attempt to show the box, for example after an update of the server. In the meantime the assistant offers an upload link instead. |

## If the address has leaked

Contact [PROVIDER] at once. [PROVIDER] replaces the address and disables the old one, so no outsider can use your subscription. Then replace the address where it is entered: the connector in Claude, ChatGPT or Le Chat, the tool in Copilot Studio (publish the agent again) or the data connector in Gemini Enterprise. Users do not need to do anything.
