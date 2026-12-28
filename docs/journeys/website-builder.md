# Build websites with a reusable agent

You get one Website Builder that remembers how you like sites made. Each chat gives it a different site, folder, words, and look.

## 1. Use an AI that can work with tools

Open **AI models** in the column on the left. Connect an AI you already use, enter a provider key, or use a suitable model in Ollama. ChatGPT sign-in opens in the browser; it does not need a terminal command.

Open the saved AI and choose **Test it**. Continue when the test says the AI answered and can use a tool.

![The current AI models page](../../githubpages/assets/screens/ai-models.png)

A provider can still run out of allowance later. [AI connection help](../features/models/connecting.md).

## 2. Give it a way to work with files

A coding AI that runs on this computer may already have file tools. For another AI, open **Apps**, choose **Add an app**, and connect a file and command app you trust.

Read what the app starts, where it can work, and what values it needs. Wait for **Works**, then try one harmless read before giving it to an agent.

![The current Apps page](../../githubpages/assets/screens/apps.png)

The project folder in the chat is the place for the site. Do not give a website agent a wider folder than it needs.

## 3. Make the Website Builder

Open **Agents** in the left column and choose **New agent**. Under **What should it do?**, enter:

```text
Build a working website from the brief in each chat.
Work only in the folder of that chat.
Use simple HTML, CSS, and JavaScript unless the brief needs something else.
Check the narrow screen layout, links, forms, and keyboard use.
Keep the person's words and design choices.
Ask before guessing an important missing fact.
At the end, say which files changed and how the site was checked.
```

Choose the tested AI under **Built by** and choose **Build it**. When it is ready, choose **Show it**. On its page, check the AI and attach the file app if this AI needs one.

![The current Agents page](../../githubpages/assets/screens/agents.png)

## 4. Give one site a clear brief

Choose **Try it**. Give the chat an empty project folder, then send a brief with:

- who the page is for;
- the words it must include;
- the sections and links;
- the look and feeling;
- what a form or button should do;
- how you will decide it is finished.

Example:

```text
Build a warm one-page site for a beginner coffee workshop called First Pour.
Include the date, three things people learn, a six-place signup form, and a
contact link. Use cream, dark green, and rust. Make it comfortable on a phone.
The signup is only a local demonstration; do not send data anywhere.
Start a local preview and check every link, the empty form, a filled form,
keyboard focus, and the narrow layout.
```

Watch the chat. Answer questions under **Needs you**. When it finishes, open the preview and check it yourself.

![A finished chat with its answer and Details open](../../githubpages/assets/screens/chat-answer.png)

## 5. Revise and reuse

Ask for one change in the same chat, then check the page again. Start a new chat with Website Builder for the next site; the general method stays with the agent, while the brief and folder stay with that chat.

A completed tool call is evidence that a file or command ran, not proof that the page is correct. Check the result, its source, and what it sends over the network.

[First agent](first-agent.md) · [When the agent asks](../features/tool-approval.md) · [Privacy and costs](../start-here/privacy.md)
