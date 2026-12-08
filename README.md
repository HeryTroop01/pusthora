# Pusthora

**A simple, organized, and personal PDF reading workspace.**

## About the Project

Pusthora is a locally hosted PDF management and reading application designed to make organizing and accessing documents simple and convenient.

It provides a clean, minimal interface where users can upload PDFs, organize them into customizable workspaces, and continue reading from where they left off. With a focus on simplicity, privacy, and usability, Pusthora keeps document management straightforward.

All PDF files and application data are stored locally on the host computer, giving users control over their documents.

## Features

- **PDF Library** — Upload, browse, search, and manage PDF documents in one place.
- **Custom Workspaces** — Organize documents into separate workspaces.
- **Reading Progress** — Automatically save reading positions for each PDF, including workspace-specific progress.
- **PDF Navigation** — Navigate documents through an intuitive reading interface.
- **Thumbnails** — Quickly identify documents using PDF previews.
- **Drag-and-Drop Organization** — Arrange documents in a preferred order.
- **Dashboard** — View library statistics, recently opened documents, and workspaces.
- **Local Storage** — Keep PDFs and application data on your own computer.
- **Private Network Access** — Access your library across your devices through a private Tailscale network.

## Technology Stack

- **Frontend:** React, Vite, PDF.js
- **Backend:** Node.js, Express
- **Database:** SQLite
- **Authentication:** Session-based authentication
- **Network Access:** Tailscale

## Project Goal

The goal of Pusthora is to provide a lightweight and intuitive alternative to complicated document management systems, making it easier to upload, organize, access, and read PDFs in one place.

## Installation & Setup

Follow these steps to install and run Pusthora on your computer.

### Prerequisites

- [Node.js](https://nodejs.org/) v20.19.0 or newer
- npm (included with Node.js)
- Git

### 1. Clone the Repository

```bash
git clone https://github.com/HeryTroop01/pusthora.git
```

Navigate to the project directory:

```bash
cd pusthora
```

### 2. Run the Setup Script

Run the automatic setup script:

```bash
node scripts/setup.cjs
```

The setup script automatically:

- Creates the required application directories.
- Creates the `.env` configuration file if it doesn't exist.
- Generates secure application secrets.
- Generates initial administrator credentials when needed.
- Preserves existing configuration and application data.

**Important:** If the setup script generates an administrator password, save it securely. The credentials are displayed in the terminal.

### 3. Install Dependencies

Install the required packages:

```bash
npm install
```

### 4. Build the Application

Create the production frontend:

```bash
npm run build
```

### 5. Start Pusthora

Launch the application:

```bash
npm start
```

The server will start on port `3000` by default.

Open your browser and visit:

```text
http://localhost:3000
```

Log in using the administrator credentials generated during setup or your existing credentials.

### Application Directories

Pusthora automatically creates the following directories:

| Directory | Purpose |
|---|---|
| `storage/pdfs/` | Stores uploaded PDF documents |
| `storage/thumbnails/` | Stores PDF thumbnails |
| `data/` | Stores the SQLite database and session data |
| `backups/` | Stores application backups |

### Updating Pusthora

To update an existing installation:

```bash
git pull
npm install
npm run build
npm start
```

Your existing PDFs, database, and configuration are preserved.

**Note:** Keep your `.env` file private. Never upload it to GitHub or share your administrator credentials.
