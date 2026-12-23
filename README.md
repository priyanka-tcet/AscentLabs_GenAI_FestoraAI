# Festora AI – AI-Powered College Event Rulebook Assistant

## About the Project

Festora AI is an AI-powered web application that helps students understand college event rulebooks easily. Users can upload PDF rulebooks, ask questions in natural language, and receive answers based on the uploaded document with page references for verification.

The main goal is to make event information easy to find, understand and verify without manually searching through lengthy PDF documents.

## Key Features

- **PDF Upload:** Upload college event rulebooks in PDF format.
- **AI Rulebook Assistant:** Ask questions in simple natural language.
- **Document Summary:** Generate summaries and important event information.
- **Smart Suggested Questions:** Get questions related to the uploaded document.
- **OCR Support:** Extract text from scanned PDF pages.
- **Source Verification:** View page citations and verify answers against the original document.
- **Guest Mode:** Explore the application without creating an account.
- **Google Login:** Sign in using a Google account.
- **Chat History:** Access previous conversations.
- **Performance Optimisation:** Improved PDF processing, caching and AI request handling.

## Technology Stack

- Frontend: React, TypeScript, Vite
- Backend: Node.js, TypeScript
- AI Integration: Google Gemini API
- Authentication: Firebase Authentication
- Database: Cloud Firestore
- PDF Processing: PDF parsing and OCR libraries
- Styling: CSS

## How It Works

1. Open Festora AI.
2. Upload a college event rulebook in PDF format.
3. Wait for document processing to complete.
4. Generate the document overview.
5. Ask questions about event rules, deadlines, prizes and other details.
6. View the AI-generated answers and verify them using page citations.

## Security and Privacy

- Gemini API credentials are configured through server-side environment secrets.
- Uploaded PDF files are handled through private server-side storage.
- User authentication and document ownership checks help protect user data.
- Rate limiting and request validation are implemented.
- The application avoids generating unsupported answers when information is not available in the document.

## Project Purpose

Festora AI was developed as a Generative AI project to demonstrate the practical use of AI in solving problems related to college event information and document understanding.

## Live Application

[Open Festora AI](https://festora-ai.ai.studio)

## Source Code

[View Festora AI on GitHub](https://github.com/priyanka-tcet/AscentLabs_GenAI_FestoraAI)

---

**Project:** Festora AI  
**Domain:** Generative AI  
**Developed using:** Google Gemini API and modern web technologies
