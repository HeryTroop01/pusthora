# Pusthora

Pusthora is a self-hosted PDF management and viewing application built with React, Vite, Express, and SQLite.

## Features

- PDF upload and management
- PDF viewing in the browser
- Workspace and document organization
- User authentication and session management
- Persistent SQLite storage
- Local self-hosting

## Requirements

- Node.js 22.12.0 or newer
- npm (included with Node.js)
- Git

Native build tools may be required if npm cannot download a prebuilt SQLite binary:

- **Windows:** Visual Studio Build Tools with the Desktop development with C++ workload.
- **macOS:** Xcode Command Line Tools, installed with `xcode-select --install`.

Use a supported Node.js version for your operating system. Node.js 22.12 or newer is required by the project dependencies.

## Installation

### 1. Download the project

Clone the repository:

```bash
git clone https://github.com/HeryTroop01/pusthora.git
cd pusthora
```

### 2. Install dependencies

```bash
npm ci
```

If installation fails while compiling `better-sqlite3`, check that the required native build tools are installed.

On Windows, install Visual Studio Build Tools and select **Desktop development with C++**.

On macOS, install the Xcode Command Line Tools:

```bash
xcode-select --install
```

Then retry:

```bash
npm ci
```

### 3. Run the setup script

```bash
npm run setup
```

The setup script creates the required application directories and generates a local `.env` file when one does not already exist.

It generates secure application secrets and an initial administrator password when needed. Keep these credentials private.

**Important:** Save the generated administrator password securely. Do not commit `.env` to Git.

### 4. Build the frontend

```bash
npm run build
```

### 5. Start the application

```bash
npm start
```

Open the application in your browser:

```text
http://localhost:3000
```

Sign in using the administrator credentials generated during setup.

## Development

For frontend development, start the backend in one terminal:

```bash
npm run server
```

Start the Vite development server in another terminal:

```bash
npm run dev
```

Open the local development URL printed by Vite.

The development server proxies API requests to the Express backend.

## Available commands

| Command | Description |
|---|---|
| `npm run setup` | Create application directories and initialize `.env` |
| `npm run dev` | Start the Vite development server |
| `npm run server` | Start the Express backend |
| `npm start` | Start the Express backend |
| `npm run build` | Build the frontend for production |
| `npm run preview` | Preview the production frontend build |
| `npm run lint` | Run Oxlint |

## Configuration

Application configuration is stored in `.env`.

The `.env.example` file documents the supported environment variables.

Important settings:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Express server port |
| `ADMIN_USERNAME` | `admin` | Initial administrator username |
| `ADMIN_PASSWORD` | Generated during setup | Initial administrator password |
| `SESSION_SECRET` | Generated during setup | Express session signing secret |
| `PDF_SIGNATURE_SECRET` | Generated during setup | PDF signature secret |
| `PDF_SIGNATURE_EXPIRY` | `60` | PDF signature expiry |
| `VITE_BASE_PATH` | `/` | Frontend base path |
| `APP_BASE_PATH` | Empty | Optional backend URL prefix |
| `VITE_ALLOWED_HOSTS` | Empty | Additional Vite development hosts |

Do not publish `.env` or share its contents.

## Deploying under a subdirectory

The default configuration serves the application from the root path:

```text
http://localhost:3000/
```

For deployment under a subdirectory, configure matching frontend and backend paths in `.env`.

For example:

```env
VITE_BASE_PATH=/pusthora/
APP_BASE_PATH=/pusthora
```

After changing the frontend base path, rebuild the frontend:

```bash
npm run build
```

Configure your reverse proxy to forward requests for that subdirectory to the Express application.

## Data and storage

The application creates and uses these directories:

```text
data/
storage/
  pdfs/
  thumbnails/
backups/
```

The SQLite database and session records are stored under `data/`. Uploaded PDFs and generated thumbnails are stored under `storage/`.

These directories contain application data and should be backed up regularly.

Do not delete them when updating the application.

## Updating the application

Back up your database and uploaded files before updating.

Then, from the project directory:

```bash
git pull
npm ci
npm run build
```

Restart the application:

```bash
npm start
```

Keep your existing `.env`, `data/`, and `storage/` directories when updating.

## Security

- Use a strong administrator password.
- Keep `.env` private.
- Do not expose the application directly to the public internet without appropriate HTTPS and network security.
- Back up the database and uploaded documents.
- Restrict access to the server and its data directories.

## License

See the repository for license information.