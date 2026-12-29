# CLIPMASTER AI

Upload long videos you own, let AI find the strongest moments, edit, caption, reframe and send them to YouTube.

## Run it on a computer
Install **Node.js 22.13+**, **FFmpeg** (with libass) and **Python 3.10+**, then:

    npm ci
    pip install -r requirements.txt
    cp .env.example .env        # add your API key(s)
    npm start                   # http://localhost:3000

Or with Docker: `cp .env.example .env`, then `docker compose up --build`.

## AI keys
Uploading, manual clipping and editing work without any key. Automatic clipping and subtitles need:
- **Speech to text**: a Groq or OpenAI key, or `STT_PROVIDER=local` (`pip install -r requirements-local-whisper.txt`; downloads a model on first use, no key).
- **Language model**: Groq, OpenAI, Gemini, OpenRouter, Anthropic, or any OpenAI-compatible server (`custom`).

One Groq key can serve both. Free tiers have rate limits that change; check the provider's page.
To add a provider, edit `server/providers/`.

## YouTube
1. Google Cloud Console: create a project, enable **YouTube Data API v3**.
2. Configure the OAuth consent screen and add yourself as a test user.
3. Create an OAuth client (Web application) with redirect URI `BASE_URL/api/youtube/callback`.
4. Put the client ID and secret in `.env`.

Google may keep uploads from unaudited API projects private. Custom thumbnails need a verified channel.
While the consent screen is in testing mode, Google expires the sign-in after about a week.

## Hosting
This needs a normal server (VPS, Render, Railway, Fly.io...) with a persistent disk. FFmpeg cannot run on
Cloudflare Workers or static hosts. Put it behind HTTPS, set `BASE_URL`, `TRUST_PROXY=1`, and `ALLOW_SIGNUP=false`
after registering. Cloudflare R2 or S3 can hold the files (`S3_*`); the server still needs working disk space
of several times your largest video, and the database lives in `DATA_DIR`, so back that up.
Run a single server instance.

### Render
Push this folder to a GitHub repository, then in Render choose New > Blueprint. `render.yaml` sets up a
512 MB Starter server with a 10 GB disk and `LOW_MEMORY=1` (720p exports).

## How it works
Upload (8 MB resumable chunks) → preview copy → speech to text in 10-minute parts → loudness and scene
measurement → language model picks moments → each is cut to a real MP4. Editor renders go through FFmpeg;
automatic reframing uses OpenCV face detection (YuNet model, MIT licence, from opencv_zoo).

## Limits
- Reframing follows **faces**. Without one it keeps the whole picture on a blurred background.
  Picking the talking person is based on mouth movement and can be wrong; use Manual position then.
- Video analysis uses speech, loudness and scene changes. It does not "watch" silent action.
- Import takes direct file links only. It does not download from YouTube or social platforms.
- Trimming uses fields and buttons; segments are not dragged on the timeline.
- Text overlays and captions use Latin-friendly fonts; other scripts may need extra fonts (`FONTS_DIR`).
- No password reset or email verification.

## Tests
    npm ci && npm test      # needs ffmpeg and opencv
Real server, FFmpeg, face tracking and S3 protocol. AI providers and Google are local stand-ins,
so test your own keys with a short video first.
