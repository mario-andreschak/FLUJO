# FLUJO pilot: tester guide

Thank you for testing FLUJO. This guide has one hour of tasks for the first day
and a short routine for each week after that. Please read the
[consent note](consent-note.md) first.

**Getting stuck is a useful result.** If a task does not work after about ten
minutes, write down where you stopped and what you saw, then move on or ask the
pilot owner. Please do not ask a friend to fix it for you without telling us;
we need to know when help was needed.

## Before you start

You need:

- a Windows, macOS or Linux computer you can install programs on;
- access to an AI model: an API key you already have (for example OpenAI,
  Anthropic, Google Gemini or OpenRouter), a supported subscription login, or a
  free local model with [Ollama](https://ollama.com);
- about an hour for day one;
- a clock or a note app, to write down two times in task 1.

Cloud AI calls may cost a little on your own account. A local Ollama model costs
nothing but needs a reasonably fast computer.

## Day one

### Task 1: install FLUJO and connect your AI

**Write down the time now.** This is the start of your first run.

1. Install the FLUJO version named in your invitation. The
   [install guide](../../start-here/install.md) has the Windows installer, a
   one-line script for macOS and Linux, and `npx flujo-ai` for people who
   already have Node.js.
2. Open [localhost:4200](http://localhost:4200) in your browser. Keep FLUJO
   running while you use it.
3. Choose **AI models → Add an AI** and follow the questions.
4. In the **⋯** menu of the new AI, choose **Test it**.

**It worked when** the test shows an answer from the model. A saved AI alone
does not mean the connection works.

If you need to create an account or get approved by an AI provider, note how
long that took. That time is not counted against FLUJO.

### Task 2: connect an app and test one tool

Apps (also called MCP servers) give the AI extra abilities, such as reading
files or opening web pages.

1. Choose **Apps**. FLUJO comes with a few built-in apps, for example
   **filesystem** (read and write files in allowed folders) and **browser**.
   You can also choose **Add an app** to get another one.
2. Click the app.
3. Press **Try** beside a tool that only reads, fill in its fields and press **Try** below them.

**It worked when** a result from the tool appears. Opening the form alone
does not count.

Practice idea, if you don't have your own yet: make a folder called
`flujo-practice` with a text file `practice-note.txt` that contains the line
`Receipt phrase: pocket-garden-042`. For the built-in filesystem app, the
folders it may use are set under **What the app needs to know**
(`FLUJO_FS_ROOTS`). Allow only the practice folder, never your whole home folder.

The [connected apps guide](../../features/mcp/overview.md) explains the screens.

### Task 3: build an agent that uses the app

1. Choose **Agents → New agent**, then **Start with an empty agent**.
2. In **What should it do?**, write for example: *"Use the connected app to
   read practice-note.txt and tell me its receipt phrase. Don't guess."*
3. Check that **AI model** shows the AI you tested, and add the app from task 2
   under **Apps**.
4. Choose **Untitled agent** at the top and give it a name. It saves by itself.
5. Choose the agent in the list, then **Chat**, and ask it the question.

**It worked when** the finished work above the answer (the line that begins with
**Worked**; click it) shows a call to the app's tool, and the answer uses what
the tool returned (for the practice note: `pocket-garden-042`).

**Write down the time now.** This is the end of your first run. Note whether
anyone helped you.

The [first helper guide](../../journeys/first-agent.md) walks through a similar
agent with screenshots.

### Task 4: approve before the agent acts

1. In the chat, click **When it asks you** (below the text of the message box)
   and choose **Ask first**.
2. Ask the same question again. FLUJO now stops before the tool runs and shows
   what the agent wants to do. Choose **Allow**.
3. Ask once more and choose **Don't allow** this time.

**It worked when** the tool ran only after you approved it, and nothing ran
when you rejected it.

### Task 5: watch the agent step by step

1. Open the **Details** of the chat, choose **Steps** and then **Pause at my next
   message**.
2. Ask the question again. Choose **Next step** until the app has answered, look
   at its answer under **What the AI gets next**, then choose **Go on**.

**It worked when** you could see which step was running, what the tool returned,
and the run finished after you continued.

### Task 6 (optional): use the same app from another program

If you already use Claude Desktop, Cursor, Cline or another program that
supports MCP, you can use the app you set up in FLUJO from there, without
setting it up twice. On the app's card, choose **Show advanced options**, then **Expose to external apps** and
follow the [API guide](../../api-reference/README.md). Keep it on
`localhost`.

**It worked when** the other program lists the app's tools and one tool call
returns a result.

## Every week (weeks 1 to 8)

1. **Use FLUJO for one real task you already do.** Pick something you would do
   anyway, for example sorting new issues or emails, checking documents, or
   watching a web page. It is fine to change the task during the pilot.
2. **At the end of the week, fill in the [weekly form](feedback-form.md).** It
   takes about five minutes. If you did not use FLUJO, say so; that is a useful
   answer.
3. **Optional: add a diagnostic report** (see below).

## Share a diagnostic report (optional)

FLUJO can create a short report about your setup on your own computer. It is
never sent anywhere by FLUJO.

1. Open **Help**.
2. Under **Report a problem**, open **A report about this FLUJO, to send along**
   and choose **Create report**.
3. Read the report. It lists versions, your operating system, how many AI
   connections, apps, agents and automations you have, their states, and how
   many runs, tool calls and errors happened in the last seven days.
4. If you are happy to share it, choose **Copy** and paste it into your weekly
   form, or **Save as file** and attach it.

The report never contains keys, passwords, prompts, conversations, file names,
folder paths, web addresses, or the names of your apps, models or agents. If you
see anything private in it, please don't send it and tell the pilot owner; that
would be a bug we need to fix.

## When something goes wrong

- Write down what you were doing, what you expected and what happened instead.
- Put that into the weekly form, or send it to the pilot owner straight away if
  it stops you from working.
- Do not send screenshots of private work, logs, API keys or exported
  workspaces.
- FLUJO has a **Report a problem** button that opens a public GitHub issue. Only use
  it for things you are happy to show publicly, and read the text before you
  send it.

## Stopping

You can stop at any time. Reply "stop" to the pilot owner. If you can, add one
line about why. Uninstalling is described in the
[uninstall guide](../../start-here/uninstall.md); back up anything you want to
keep first.
