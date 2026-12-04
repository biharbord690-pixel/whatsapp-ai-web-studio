# WhatsApp AI Web Studio

Full-stack WhatsApp Web AI Multi-Agent Dashboard built with Node.js, Express, WebSockets, Baileys, Google Gemini, Pollinations.AI, and FFmpeg — **100% free media generation** and **ready to deploy on Render**.

## Features

- **8-Digit Pairing Code in the Browser:** Enter your phone number directly on the website, get an `XXXX-XXXX` code, and link WhatsApp without scanning any QR code.
- **Full WhatsApp Web UI:** Contact Profile Pictures (DP), live chat list, unread badges, search/filters, and real-time message threads showing **who sent what** (`Contact` vs `AI Agent` vs `You`).
- **100% Free AI Chat, Images & Videos:**
  - **Chat, Scripts & Code:** Google Gemini (`gemini-3.5-flash-lite`) with tool-calling agent routing.
  - **Images:** Free via Pollinations.AI (no paid API required; optional free `POLLINATIONS_API_KEY` removes the 45s per-IP wait).
  - **Videos:** Free animated MP4 rendering using AI scene frames + `ffmpeg` (pre-installed in `Dockerfile`).
- **Control from the Website:** Send manual messages, trigger AI replies/images/videos directly from the web composer, toggle AI auto-reply per chat, and update API keys in the Settings modal.

## Deploy on Render (Free Plan)

1. Push this repo to GitHub (or connect your GitHub repo on [Render](https://render.com)).
2. Create a **New Web Service** (or **Blueprint** using `render.yaml`) — Render automatically uses `Dockerfile` so `ffmpeg` is installed for free video rendering.
3. Add Environment Variables on Render:
   - `GEMINI_API_KEY` — Your free Gemini key from [Google AI Studio](https://aistudio.google.com/apikey)
   - `ADMIN_PASSWORD` *(Recommended)* — Protects your public dashboard URL with a password
   - `POLLINATIONS_API_KEY` *(Optional)* — Free key from [enter.pollinations.ai](https://enter.pollinations.ai)
4. Open your Render URL → click **Connect WhatsApp (8-Digit Code)** → enter your number (`91XXXXXXXXXX`) → paste the code in **WhatsApp → Linked Devices → Link with phone number instead**.

> **Render Free Tier Note:** Render's free tier sleeps after inactivity and uses an ephemeral filesystem, so `auth_info/` and `data/` reset on a fresh deploy/restart. For 24/7 uptime and persistent WhatsApp sessions, attach a Render Disk or run on a persistent host.

## Run Locally

```bash
pnpm install
cp .env.example .env
pnpm start
```
Open `http://localhost:3000`.
