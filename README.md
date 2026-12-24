# LectureMind — Evidence-grounded lecture intelligence

LectureMind turns classroom recordings, YouTube lectures, web resources, and notes into structured, searchable learning material. Learners can explore one lecture with a cited tutor, build interactive concept maps, extract knowledge from web sources, or ask a Research Lab question across the lectures they are authorized to access.

---

## 🏗️ System Architecture

```
lecturemind/
├── client/                     # React Frontend (Vite + Tailwind CSS + React Router)
│   └── src/
│       ├── components/         # UI components, LearningMapCanvas, MarkdownMessage, webResearch
│       ├── context/            # Auth, Theme, and Sidebar React contexts
│       ├── pages/              # Route pages (Dashboard, Upload, LectureDetail, ResearchLab, WebExtractor, etc.)
│       ├── services/           # Frontend API client
│       └── utils/              # Client helper utilities
├── server/                     # Node.js + Express Backend REST API
│   ├── prisma/                 # Prisma ORM Schema configured for Neon PostgreSQL + pgvector
│   ├── scripts/                # Verification and test scripts
│   └── src/
│       ├── config/             # Environment & Prisma client configuration
│       ├── controllers/        # Express request controllers
│       ├── middleware/         # Auth, error handling, validation middleware
│       ├── routes/             # API routes (auth, lectures, ai, subjects, payments, research, web-research)
│       ├── services/           # Core domain services
│       │   ├── gemini/         # Modular Google Gemini AI services (analysis, concepts, maps, RAG, embeddings)
│       │   ├── groq/           # Groq Whisper speech-to-text service
│       │   ├── rag/            # Chunking, indexing, hybrid semantic + lexical retrieval
│       │   └── webResearch/    # Web crawler, robots.txt, PDF extractor, scorer, job manager & reports
│       └── server.js           # Server entry point
├── README.md
└── .gitignore
```

---

## 🛠️ Tech Stack

- **Frontend**: React 18 (JavaScript), React Router v6, Tailwind CSS, Vite, Lucide Icons, `@react-oauth/google`
- **Backend**: Node.js, Express.js (ES Modules), REST API, Multer, Nodemailer
- **Database**: PostgreSQL on [Neon](https://neon.tech) with `pgvector`, Prisma ORM
- **AI & Transcription**:
  - Google Gemini API (`@google/generative-ai`) for analysis, concept extraction, learning maps, embeddings, and RAG answers
  - Groq Whisper (`whisper-large-v3`) for fast multilingual speech-to-text (English, Nepali, Hindi)
  - Optional AI fallbacks: Amazon Bedrock (`@aws-sdk/client-bedrock-runtime`) and OpenRouter
- **Media & Web Extraction**: `youtube-dl-exec`, `ffmpeg-static`, `music-metadata`, SPA/HTML & PDF web extraction
- **Lecture Research**: PostgreSQL `pgvector` semantic retrieval combined with PostgreSQL full-text search

## Product Capabilities

- **Multi-source lecture ingestion**: Upload audio recordings, import YouTube lectures, or paste notes with real-time analysis progress tracking
- **Multilingual audio transcription & playback**: Groq Whisper and Gemini audio transcription with timestamped segments and persistent lecture playback
- **AI summaries & concept maps**: Automated summaries, concept extraction, relationship extraction, and interactive, editable concept relationship maps
- **Lecture-scoped RAG tutor**: Transcript-grounded Q&A with validated source citations
- **Research Lab**: Cross-lecture semantic + lexical retrieval across transcripts the signed-in learner is authorized to access, with links to the source lecture and passage; subject workspaces can scope questions to that subject's lectures
- **Web Extractor & Web Research**: Crawl web pages and PDFs (respecting `robots.txt`), extract structured content, and save research history
- **Subject workspaces & access control**: Invite-based classroom access (`/join/:inviteCode`), role-aware lecture visibility, bookmarks, and lecture exports
- **Auth & billing**: Email/password authentication, Google OAuth2, Brevo SMTP password reset, onboarding flow, and eSewa payment integration

## System Design

```mermaid
flowchart LR
  A[Audio, YouTube, Web, or Notes] --> B[Transcript with timed segments]
  B --> C[Concepts, summary and learning map]
  B --> D[Passage chunking]
  D --> E[Gemini embeddings]
  E --> F[(PostgreSQL + pgvector)]
  D --> G[(PostgreSQL full-text index)]
  H[Question] --> I[Semantic + lexical retrieval]
  F --> I
  G --> I
  I --> J[Grounded Gemini response]
  J --> K[Validated source references]
  K --> L[Lecture and timestamp links]
```

The retrieval service embeds a question once, collects semantic and keyword candidates, then combines semantic similarity and lexical coverage with a 75/25 weighting. Each candidate retains the lecture ID, passage index, transcript timestamp, and speaker metadata. The answer model receives only the retrieved passages and must cite source IDs. The API validates those IDs against the retrieval result and returns citations from the database. Library-wide retrieval first builds the set of lectures the signed-in user can access through ownership, subject enrollment, or teaching role, then searches only those lecture IDs.

### Capstone Research Framing

**Research question:** How effectively can hybrid semantic and lexical retrieval find useful evidence across classroom transcripts while keeping each answer traceable to its source and access-controlled to the learner?

The implementation provides a testable system for that question. A defensible evaluation can compare keyword-only, vector-only, and hybrid retrieval on a manually labeled set of lecture questions. Report retrieval Recall@5 and mean reciprocal rank; assess generated answers with citation precision, citation coverage, and unsupported-claim rate; then measure task completion time and perceived usability with a small student study. Record the question set, retrieval configuration, model version, and rating rubric so results can be reproduced. No evaluation scores are claimed in this repository yet.

---

## 🚀 Getting Started

### Prerequisites

- Node.js (v18 or higher recommended)
- npm or yarn
- Neon PostgreSQL account & connection string (with `pgvector` enabled)
- Google AI Studio Gemini API Key
- Optional: Groq API Key (for Whisper transcription), Google OAuth2 Client ID, Brevo SMTP credentials, OpenRouter API Key, Amazon Bedrock credentials

---

### 1. Backend Setup

```bash
cd server
npm install
```

Create a `.env` file inside `server/` (see [server/.env.example](server/.env.example)):

```env
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:5173

DATABASE_URL="postgresql://username:password@ep-pooler.region.neon.tech/neondb?sslmode=require"
DIRECT_URL="postgresql://username:password@ep-direct.region.neon.tech/neondb?sslmode=require"

GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_TEXT_MODEL=gemini-flash-lite-latest
GEMINI_ANALYSIS_MODEL=gemini-flash-lite-latest
GEMINI_AUDIO_MODEL=gemini-3.5-transcribe

JWT_SECRET=your_jwt_secret_key_change_in_production
JWT_EXPIRES_IN=7d

# Optional: Groq Whisper, Google OAuth, Brevo SMTP, OpenRouter, Amazon Bedrock
GROQ_API_KEY=your_groq_api_key_here
GROQ_WHISPER_MODEL=whisper-large-v3
GOOGLE_CLIENT_ID=your_google_client_id_here
```

Generate Prisma Client and run migrations:

```bash
npx prisma generate
npx prisma migrate dev --name init
```

Start the backend development server:

```bash
npm run dev
```

The backend health check will be available at:
`http://localhost:5000/api/health`

### Audio Transcription and Playback

Audio transcription supports Groq Whisper (`whisper-large-v3`) and the configured Gemini audio model. Uploaded recordings are kept on the backend so they can be played from the lecture page.

By default, audio files are stored in `server/storage/audio` when the backend starts from `server/`. Set `AUDIO_STORAGE_DIR` to a persistent writable directory in deployments. The configured disk must persist across restarts; ephemeral serverless filesystems will not retain recordings.

---

### 2. Frontend Setup

```bash
cd ../client
npm install
```

Start the frontend development server:

```bash
npm run dev
```

The application will run at:
`http://localhost:5173`

---

## 📡 API Endpoints

| Prefix | Description |
|---|---|
| `/api/health` | Service health status, uptime, and timestamp |
| `/api/auth` | User registration, login, Google OAuth, password reset |
| `/api/lectures` | Lecture upload, YouTube import, transcript, playback, CRUD & export |
| `/api/ai` | Summarization, concept extraction, learning maps, lecture RAG tutor |
| `/api/subjects` | Subject workspaces, enrollments, invite links |
| `/api/research` | Cross-lecture & subject-scoped Research Lab Q&A (`/ask`) |
| `/api/web-research` | Web Extractor & research jobs (`/jobs`, `/history`) |
| `/api/payments` | eSewa payment initiation & verification |

---

## 🗺️ Frontend Routes

| Route | Page / Purpose |
|---|---|
| `/` | Landing page & overview |
| `/login`, `/register` | User authentication |
| `/forgot-password`, `/reset-password` | Password recovery flow |
| `/onboarding` | Initial user onboarding |
| `/dashboard` | User dashboard & recent sessions |
| `/subjects`, `/subjects/:id` | Subject workspaces & details |
| `/subjects/:id/research` | Subject-scoped Research Lab |
| `/join/:inviteCode` | Join a subject via invite link |
| `/upload` | Lecture audio, YouTube & notes upload workflow |
| `/lectures` | Lectures library |
| `/lectures/:id` | Lecture learning map, transcript, summary & RAG tutor |
| `/research` | Cross-lecture Research Lab |
| `/web-extract` | Web Extractor & web research history |
| `/payment/success`, `/payment/failure` | eSewa payment callbacks |
