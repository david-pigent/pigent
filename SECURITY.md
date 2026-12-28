# Security

## What it protects

- The server listens on `127.0.0.1` only. It checks the Host and Origin headers and needs a custom header for every change, so a website you visit cannot use your agent.
- The agent sees one folder that you pick. Hidden files, `.env` files, links that lead outside, whole drives and your home folder are refused.
- Writing a file and keeping a memory need your click every time. An old file is backed up before it is replaced.
- There is no tool for running commands, opening websites or sending messages.
- The page loads nothing from the internet, and links or images in an answer are shown as plain text.
- Trading scripts are read by a small interpreter with a fixed list of words. They are never run as code, cannot see anything but prices, and stop after two seconds.
- Spreadsheets made by the agent can only hold plain sums. Links, outside data and programs in formulas are written as text.
- With a passcode, model and exchange keys are encrypted (scrypt and AES-256-GCM), and the app answers nothing until it is unlocked. Wrong guesses are slowed down.
- An exchange key is only accepted with a passcode, and only when it cannot withdraw. Every order outside practice needs a click, is limited, and is dropped if the price moved more than 1% or two minutes passed.
- An order without a reply is looked up by its own number. It is never sent twice.
- Ollama cloud models are blocked, because they look local but send your chat to a server.

## What it does not protect

- With an online service, your chat and the file text the agent reads are sent to that service.
- Without a passcode, model keys are plain text in `.pigent/keys.json`. Chats, memory and practice orders are always plain files. Anyone who can use your account on this computer can read them.
- When trading is on, coin names and orders are sent to Binance.
- Text in a file can still try to mislead the model. Read what it asks to save before you click yes.
- Another program running under your account can reach the agent.

## Reporting a problem

Open a private security advisory on the repository page. Please do not post it as a public issue first.
