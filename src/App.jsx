import React, {
  useState,
  useEffect,
  useRef,
  useLayoutEffect
} from "react";

import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

import "./App.css";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;


// ============================================
// API HELPER
// ============================================

import { apiPath } from "./utils/paths";

async function apiRequest(url, options = {}) {
  let requestUrl = url;

  if (url.startsWith("/api/")) {
    requestUrl = apiPath(url.slice(5));
  }

  const response = await fetch(requestUrl, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...options.headers
    }
  });

  if (response.status === 401) {
    throw new Error("Your session has expired. Please log in again.");
  }

  if (!response.ok) {
    let message = "The server request failed.";

    try {
      const result = await response.json();
      message = result.error || message;
    } catch {}

    throw new Error(message);
  }

  return response;
}


// ============================================
// PDF THUMBNAIL GENERATION
// ============================================

async function generatePDFThumbnail(pdf) {
  const page = await pdf.getPage(1);

  const scale = 0.5;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("Could not create thumbnail canvas.");
  }

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  await page.render({
    canvasContext: context,
    viewport
  }).promise;

  const image = canvas.toDataURL("image/png");

  canvas.width = 0;
  canvas.height = 0;

  return image;
}


// ============================================
// CREATE AND SAVE THUMBNAIL
// ============================================

async function createAndSaveThumbnail(documentId, pdf) {
  try {
    const image = await generatePDFThumbnail(pdf);

    const response = await apiRequest(
      `/api/files/${encodeURIComponent(documentId)}/thumbnail`,
      {
        method: "POST",
        body: JSON.stringify({ image })
      }
    );

    await response.json();

    // Tell all thumbnail components to refresh.
    window.dispatchEvent(
      new CustomEvent("pdf-thumbnail-updated", {
        detail: { documentId }
      })
    );

  } catch (error) {
    console.error(
      `Could not generate thumbnail for ${documentId}:`,
      error
    );
  }
}


// ============================================
// LOAD PDF FROM SERVER
// ============================================

async function loadPDFDocument(documentData, workspaceId = null) {

  // 1. Generate a short-lived signature.
  const signatureUrl = workspaceId
    ? `/api/workspaces/${encodeURIComponent(workspaceId)}/documents/${encodeURIComponent(documentData.id)}/signature`
    : `/api/files/${encodeURIComponent(documentData.id)}/signature`;

  const signatureResponse = await apiRequest(signatureUrl, {
    method: "POST"
  });

  if (!signatureResponse.ok) {
    throw new Error("Could not generate PDF access signature.");
  }

  const token = await signatureResponse.json();

  // 2. Construct the signed PDF content URL.
  const contentUrl = workspaceId
    ? `/api/workspaces/${encodeURIComponent(workspaceId)}/documents/${encodeURIComponent(documentData.id)}/content`
    : `/api/files/${encodeURIComponent(documentData.id)}/content`;

  const signedUrl =
    `${contentUrl}?expires=${encodeURIComponent(token.expiresAt)}` +
    `&signature=${encodeURIComponent(token.signature)}`;

  // 3. Fetch PDF bytes.
  const response = await apiRequest(signedUrl);

  if (!response.ok) {
    throw new Error("Could not load PDF content.");
  }

  const data = new Uint8Array(
    await response.arrayBuffer()
  );

  // 4. Load PDF using PDF.js.
  const loadingTask = pdfjsLib.getDocument({
    data,
    isEvalSupported: false
  });

  const pdf = await loadingTask.promise;

  // 5. Generate thumbnail.
  createAndSaveThumbnail(documentData.id, pdf);

  return {
    ...documentData,
    pdf
  };
}


// ============================================
// ARROW ICONS
// ============================================

function Arrow({ direction }) {
  return (
    <svg viewBox="0 0 24 24">
      {direction === "left" ? (
        <path d="M15 18L9 12L15 6" />
      ) : (
        <path d="M9 18L15 12L9 6" />
      )}
    </svg>
  );
}


// ============================================
// INDIVIDUAL PDF PAGE
// ============================================

function PDFPage({ page, width, root }) {
  const wrapperRef = useRef(null);
  const canvasRef = useRef(null);
  const renderTaskRef = useRef(null);

  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = wrapperRef.current;

    if (!element || !root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      {
        root,
        rootMargin: "1200px 0px"
      }
    );

    observer.observe(element);

    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    if (!visible || !canvasRef.current || !width) return;

    let cancelled = false;

    async function renderPage() {
      try {
        const pageWidth = page.view[2] - page.view[0];

        const viewport = page.getViewport({
          scale: width / pageWidth
        });

        const canvas = canvasRef.current;

        if (!canvas) return;

        const context = canvas.getContext("2d", {
          alpha: false
        });

        const dpr = Math.min(
          window.devicePixelRatio || 1,
          2
        );

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);

        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        const task = page.render({
          canvasContext: context,
          viewport,
          transform: [dpr, 0, 0, dpr, 0, 0],
          background: "#ffffff"
        });

        renderTaskRef.current = task;

        await task.promise;

        if (!cancelled) {
          renderTaskRef.current = null;
        }
      } catch (error) {
        if (error.name !== "RenderingCancelledException") {
          console.error("PDF rendering error:", error);
        }
      }
    }

    renderPage();

    return () => {
      cancelled = true;

      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
      }
    };
  }, [visible, page, width]);

  const aspectRatio =
    (page.view[2] - page.view[0]) /
    (page.view[3] - page.view[1]);

  return (
    <div
      ref={wrapperRef}
      className="pdf-page-wrapper"
      style={{
        width,
        aspectRatio
      }}
    >
      <canvas
        ref={canvasRef}
        className="pdf-canvas"
      />
    </div>
  );
}


// ============================================
// PDF FIRST-PAGE THUMBNAIL
// ============================================

function PDFThumbnail({ documentId, name }) {
  const [failed, setFailed] = useState(false);
  const [thumbnailVersion, setThumbnailVersion] = useState(0);

  useEffect(() => {
    setFailed(false);
    setThumbnailVersion(0);

    function handleThumbnailUpdate(event) {
      if (event.detail?.documentId === documentId) {
        setFailed(false);
        setThumbnailVersion(Date.now());
      }
    }

    window.addEventListener(
      "pdf-thumbnail-updated",
      handleThumbnailUpdate
    );

    return () => {
      window.removeEventListener(
        "pdf-thumbnail-updated",
        handleThumbnailUpdate
      );
    };
  }, [documentId]);

  return (
    <div className="pdf-thumbnail">
      {!failed ? (
        <img
          key={`${documentId}-${thumbnailVersion}`}
          src={`${apiPath(
  `files/${encodeURIComponent(documentId)}/thumbnail`
)}?v=${thumbnailVersion}`}
          alt={`Preview of ${name || "PDF"}`}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="pdf-thumbnail-fallback">
          PDF
        </div>
      )}
    </div>
  );
}

// ============================================
// FORMAT FILE SIZE
// ============================================

function formatFileSize(bytes) {
  if (!bytes) return "0 KB";

  const units = ["B", "KB", "MB", "GB"];

  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );

  return `${(bytes / Math.pow(1024, index)).toFixed(
    index === 0 ? 0 : 1
  )} ${units[index]}`;
}


// ============================================
// FORMAT DATE
// ============================================

function parseDate(value) {
  if (!value) return 0;

  const normalized = value.includes("T")
    ? value
    : `${value.replace(" ", "T")}Z`;

  const timestamp = new Date(normalized).getTime();

  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function formatDate(value) {
  if (!value) return "Never";

  const timestamp = parseDate(value);

  if (!timestamp) return "Unknown";

  return new Date(timestamp).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}


// ============================================
// LIBRARY PAGE
// ============================================

function LibraryPage({
  documents,
  username,
  onOpen,
  onUpload,
  onLogout,
  onNavigate,
  loading,
  error
}) {
  const [search, setSearch] = useState("");

  const filteredDocuments = documents.filter((doc) =>
    doc.name.toLowerCase().includes(search.toLowerCase())
  );

  const recentDocuments = [...documents]
    .filter((doc) => doc.lastOpenedAt)
    .sort(
      (a, b) =>
        parseDate(b.lastOpenedAt) -
        parseDate(a.lastOpenedAt)
    )
    .slice(0, 6);

  return (
    <div className="library-page">

      <header className="library-header">

        <div className="library-brand">
          <h1>MultiPDF</h1>
          <span>Personal PDF Library</span>
        </div>

        <div className="library-header-actions">

          <button
            className="library-nav-button"
            onClick={() => onNavigate("dashboard")}
          >
            Dashboard
          </button>

          <button
            className="library-nav-button"
            onClick={() => onNavigate("workspaces")}
          >
            Workspaces
          </button>

          <span className="library-username">
            {username}
          </span>

          <button
            className="library-logout"
            onClick={onLogout}
          >
            Log out
          </button>

        </div>

      </header>


      <main className="library-content">

        <section className="library-title-row">

          <div>
            <h2>My Library</h2>

            <p>
              Your documents, all in one place.
            </p>
          </div>

          <button
            className="library-upload-button"
            onClick={onUpload}
            disabled={loading}
          >
            <span>+</span>
            Upload PDFs
          </button>

        </section>


        {/* RECENTLY VIEWED */}

        <section className="library-section">

          <div className="library-section-heading">

            <div>
              <h3>Recently Viewed</h3>

              <p>
                Continue reading your recent documents.
              </p>
            </div>

          </div>


          {recentDocuments.length > 0 ? (

            <div className="recent-grid">

              {recentDocuments.map((doc) => (

                <button
                  key={doc.id}
                  className="recent-card"
                  onClick={() => onOpen(doc.id)}
                >

                  <div className="recent-card-preview">
                    <PDFThumbnail
  documentId={doc.id}
  name={doc.name}
/>
                  </div>

                  <div className="recent-card-info">

                    <span className="recent-card-name">
                      {doc.name}
                    </span>

                    <span className="recent-card-date">
                      Last opened {formatDate(doc.lastOpenedAt)}
                    </span>

                  </div>

                </button>

              ))}

            </div>

          ) : (

            <div className="recent-empty">
              <div className="recent-empty-icon">◷</div>

              <span>
                Your recently viewed PDFs will appear here.
              </span>
            </div>

          )}

        </section>


        {/* ALL FILES */}

        <section className="library-section all-files-section">

          <div className="all-files-heading">

            <div>
              <h3>All Files</h3>

              <p>
                {documents.length} documents in your library
              </p>
            </div>

            <input
              className="library-search"
              type="search"
              placeholder="Search files..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />

          </div>


          <div className="files-table-wrapper">

            <table className="files-table">

              <thead>
                <tr>
                  <th>File Name</th>
                  <th>Size</th>
                  <th>Last Opened</th>
                  <th>Uploaded</th>
                </tr>
              </thead>

              <tbody>

                {filteredDocuments.map((doc) => (

                  <tr
                    key={doc.id}
                    onClick={() => onOpen(doc.id)}
                    className="file-table-row"
                  >

                    <td className="file-name-cell">

                      <div className="file-type-icon">
                        PDF
                      </div>

                      <span title={doc.name}>
                        {doc.name}
                      </span>

                    </td>

                    <td>
                      {formatFileSize(doc.size)}
                    </td>

                    <td>
                      {formatDate(doc.lastOpenedAt)}
                    </td>

                    <td>
                      {formatDate(doc.uploadedAt)}
                    </td>

                  </tr>

                ))}

                {filteredDocuments.length === 0 && (

                  <tr>
                    <td
                      colSpan="4"
                      className="files-empty"
                    >
                      {documents.length === 0
                        ? "No PDFs uploaded yet."
                        : "No matching files found."}
                    </td>
                  </tr>

                )}

              </tbody>

            </table>

          </div>

        </section>


        {loading && (
          <div className="library-loading">
            Loading your documents...
          </div>
        )}

        {error && (
          <div className="library-error">
            {error}
          </div>
        )}

      </main>

    </div>
  );
}

// ============================================
// SHARED PAGE LAYOUT
// ============================================

function AppPageLayout({
  activePage,
  username,
  onNavigate,
  onLogout,
  children
}) {
  return (
    <div className="library-page">

      <header className="library-header">

        <div
          className="library-brand"
          onClick={() => onNavigate("dashboard")}
          style={{ cursor: "pointer" }}
        >
          <h1>MultiPDF</h1>
          <span>Personal PDF Library</span>
        </div>

        <div className="library-header-actions">

          <button
            className={`library-nav-button ${
              activePage === "dashboard" ? "active" : ""
            }`}
            onClick={() => onNavigate("dashboard")}
          >
            Dashboard
          </button>

          <button
            className={`library-nav-button ${
              activePage === "library" ? "active" : ""
            }`}
            onClick={() => onNavigate("library")}
          >
            Library
          </button>

          <button
            className={`library-nav-button ${
              activePage === "workspaces" ||
              activePage === "workspace-detail"
                ? "active"
                : ""
            }`}
            onClick={() => onNavigate("workspaces")}
          >
            Workspaces
          </button>

          <span className="library-username">
            {username}
          </span>

          <button
            className="library-logout"
            onClick={onLogout}
          >
            Log out
          </button>

        </div>

      </header>

      <main className="library-content">
        {children}
      </main>

    </div>
  );
}

// ============================================
// DASHBOARD PAGE
// ============================================

function DashboardPage({
  documents,
  dashboardData,
  workspaces,
  username,
  onNavigate,
  onOpen,
  onOpenWorkspace,
  onLogout,
  loading,
  error
}) {
  const recentDocuments = [...documents]
    .filter((doc) => doc.lastOpenedAt)
    .sort(
      (a, b) =>
        parseDate(b.lastOpenedAt) -
        parseDate(a.lastOpenedAt)
    )
    .slice(0, 6);

  const stats = dashboardData?.stats || {};

  return (
    <AppPageLayout
      activePage="dashboard"
      username={username}
      onNavigate={onNavigate}
      onLogout={onLogout}
    >

      {/* PAGE TITLE */}

      <section className="library-title-row">

        <div>
          <h2>Dashboard</h2>
          <p>Your personal document overview.</p>
        </div>

        <button
          className="library-upload-button"
          onClick={() => onNavigate("library")}
        >
          Browse Library
        </button>

      </section>


      {/* STATISTICS */}

      <section className="library-section">

        <div className="dashboard-library-stats">

          <article className="dashboard-library-stat">
            <span>Total PDFs</span>

            <strong>
              {stats.documentCount ?? documents.length}
            </strong>
          </article>

          <article className="dashboard-library-stat">
            <span>Storage Used</span>

            <strong>
              {formatFileSize(stats.storageUsed || 0)}
            </strong>
          </article>

          <article className="dashboard-library-stat">
            <span>Workspaces</span>

            <strong>
              {stats.workspaceCount ?? workspaces.length}
            </strong>
          </article>

        </div>

      </section>


      {/* RECENTLY VIEWED */}

      <section className="library-section">

        <div className="library-section-heading">

          <div>
            <h3>Recently Viewed</h3>
            <p>Continue reading your recent documents.</p>
          </div>

          <button
            className="dashboard-inline-link"
            onClick={() => onNavigate("library")}
          >
            View all →
          </button>

        </div>

        {recentDocuments.length > 0 ? (

          <div className="recent-grid">

            {recentDocuments.map((doc) => (

              <button
                key={doc.id}
                className="recent-card"
                onClick={() => onOpen(doc.id)}
              >

                <div className="recent-card-preview">
                  <PDFThumbnail
  documentId={doc.id}
  name={doc.name}
/>
                </div>

                <div className="recent-card-info">

                  <span className="recent-card-name">
                    {doc.name}
                  </span>

                  <span className="recent-card-date">
                    Last opened {formatDate(doc.lastOpenedAt)}
                  </span>

                </div>

              </button>

            ))}

          </div>

        ) : (

          <div className="recent-empty">
            <div className="recent-empty-icon">◷</div>
            <span>No recently viewed PDFs yet.</span>
          </div>

        )}

      </section>


      {/* WORKSPACES */}

      <section className="library-section">

        <div className="library-section-heading">

          <div>
            <h3>Your Workspaces</h3>
            <p>Organize your documents into collections.</p>
          </div>

          <button
            className="dashboard-inline-link"
            onClick={() => onNavigate("workspaces")}
          >
            View all →
          </button>

        </div>

        {workspaces.length > 0 ? (

          <div className="dashboard-library-workspaces">

            {workspaces.slice(0, 4).map((workspace) => (

              <button
                key={workspace.id}
                className="dashboard-library-workspace"
                onClick={() => onOpenWorkspace(workspace.id)}
              >

                <span className="dashboard-workspace-symbol">
                  ▦
                </span>

                <strong>{workspace.name}</strong>

                <small>
                  {workspace.documentCount || 0} documents
                </small>

              </button>

            ))}

          </div>

        ) : (

          <div className="recent-empty">

            <span>No workspaces created yet.</span>

            <button
              className="dashboard-inline-link"
              onClick={() => onNavigate("workspaces")}
            >
              Create workspace →
            </button>

          </div>

        )}

      </section>


      {loading && (
        <div className="library-loading">
          Loading your dashboard...
        </div>
      )}

      {error && (
        <div className="library-error">
          {error}
        </div>
      )}

    </AppPageLayout>
  );
}


// ============================================
// WORKSPACES PAGE
// ============================================

function WorkspacesPage({
  workspaces,
  onCreate,
  onOpen,
  onRename,
  onDelete,
  onNavigate,
  username,
  onLogout,
  loading,
  error
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);

  async function handleCreate(event) {
    event.preventDefault();

    const cleanName = name.trim();

    if (!cleanName) return;

    const created = await onCreate(
      cleanName,
      description.trim()
    );

    if (created) {
      setName("");
      setDescription("");
      setShowCreateForm(false);
    }
  }

  return (
    <AppPageLayout
      activePage="workspaces"
      username={username}
      onNavigate={onNavigate}
      onLogout={onLogout}
    >
      <section className="library-title-row">
        <div>
          <h2>Workspaces</h2>
          <p>Organize your PDFs into collections.</p>
        </div>

        <button
          className="library-upload-button"
          onClick={() => setShowCreateForm((value) => !value)}
        >
          + Create workspace
        </button>
      </section>

      {showCreateForm && (
        <form
          className="workspace-create-form"
          onSubmit={handleCreate}
        >
          <h3>Create a workspace</h3>

          <label htmlFor="workspace-name">
            Workspace name
          </label>

          <input
            id="workspace-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Research, Projects, Study"
            maxLength={100}
            required
            autoFocus
          />

          <label htmlFor="workspace-description">
            Description (optional)
          </label>

          <textarea
            id="workspace-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What is this workspace for?"
            maxLength={500}
            rows={3}
          />

          <div className="workspace-form-actions">
            <button
              type="button"
              className="workspace-secondary-button"
              onClick={() => setShowCreateForm(false)}
            >
              Cancel
            </button>

            <button
              type="submit"
              className="library-upload-button"
            >
              Create
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="library-error">
          {error}
        </div>
      )}

      {loading ? (
        <div className="library-loading">
          Loading workspaces...
        </div>
      ) : workspaces.length > 0 ? (
        <section className="library-section">
          <div className="library-section-heading">
            <div>
              <h3>All Workspaces</h3>
              <p>{workspaces.length} workspaces</p>
            </div>
          </div>

          <div className="workspace-grid">
            {workspaces.map((workspace) => (
              <article
                className="workspace-card"
                key={workspace.id}
              >
                <button
                  className="workspace-card-main"
                  onClick={() => onOpen(workspace.id)}
                >
                  <span className="workspace-card-icon">
                    ▦
                  </span>

                  <strong>{workspace.name}</strong>

                  <span className="workspace-card-description">
                    {workspace.description || "No description"}
                  </span>

                  <span className="workspace-document-count">
                    {workspace.documentCount || 0} documents
                  </span>
                </button>

                <div className="workspace-card-actions">
                  <button onClick={() => onRename(workspace)}>
                    Rename
                  </button>

                  <button
                    className="workspace-delete-button"
                    onClick={() => onDelete(workspace)}
                  >
                    Delete
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : (
        <div className="recent-empty">
          <div className="recent-empty-icon">▦</div>
          <strong>Your workspaces will appear here</strong>
          <p>Create your first workspace to get started.</p>
        </div>
      )}
    </AppPageLayout>
  );
}


// ============================================
// WORKSPACE DETAIL PAGE
// ============================================

function WorkspaceDetailPage({
  workspace,
  workspaceDocuments,
  documents,
  onBack,
  onOpen,
  onAddDocuments,
  onRemoveDocument,
  onNavigate,
  username,
  onLogout,
  loading,
  error
}) {
  const [showAddDocuments, setShowAddDocuments] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);

  const availableDocuments = documents.filter(
    (document) =>
      !workspaceDocuments.some(
        (item) => item.id === document.id
      )
  );

  function toggleDocument(id) {
    setSelectedIds((previous) =>
      previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous, id]
    );
  }

  async function handleAddSelected() {
    if (!selectedIds.length) return;

    const success = await onAddDocuments(selectedIds);

    if (success) {
      setSelectedIds([]);
      setShowAddDocuments(false);
    }
  }

  return (
    <AppPageLayout
      activePage="workspace-detail"
      username={username}
      onNavigate={onNavigate}
      onLogout={onLogout}
    >
      <section className="library-title-row">
        <div>
          <div className="workspace-breadcrumb">
            <button onClick={onBack}>
              Workspaces
            </button>

            <span>/</span>

            <span>
              {workspace?.name || "Workspace"}
            </span>
          </div>

          <h2>{workspace?.name || "Workspace"}</h2>

          <p>
            {workspace?.description ||
              "Documents in this workspace."}
          </p>

          <span className="workspace-detail-count">
            {workspaceDocuments.length} documents
          </span>
        </div>

        <button
          className="library-upload-button"
          onClick={() => setShowAddDocuments((value) => !value)}
        >
          + Add PDFs
        </button>
      </section>

      {showAddDocuments && (
        <section className="library-section workspace-add-panel">
          <div className="workspace-add-heading">
            <div>
              <h3>Add documents</h3>
              <p>Select PDFs from your existing library.</p>
            </div>

            <button
              className="workspace-close-button"
              onClick={() => {
                setShowAddDocuments(false);
                setSelectedIds([]);
              }}
              aria-label="Close add documents panel"
            >
              ×
            </button>
          </div>

          {availableDocuments.length > 0 ? (
            <>
              <div className="workspace-select-list">
                {availableDocuments.map((document) => (
                  <label
                    className="workspace-select-item"
                    key={document.id}
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(document.id)}
                      onChange={() => toggleDocument(document.id)}
                    />

                    <span>{document.name}</span>

                    <small>
                      {formatFileSize(document.size)}
                    </small>
                  </label>
                ))}
              </div>

              <button
                className="library-upload-button"
                onClick={handleAddSelected}
                disabled={!selectedIds.length}
              >
                Add selected ({selectedIds.length})
              </button>
            </>
          ) : (
            <p className="workspace-no-available">
              All your library PDFs are already in this workspace.
            </p>
          )}
        </section>
      )}

      {error && (
        <div className="library-error">
          {error}
        </div>
      )}

      {loading ? (
        <div className="library-loading">
          Loading workspace documents...
        </div>
      ) : workspaceDocuments.length > 0 ? (
        <section className="library-section">
          <div className="workspace-document-grid">
            {workspaceDocuments.map((document) => (
              <article
                className="workspace-document-card"
                key={document.id}
              >
                <button
                  className="workspace-document-open"
                  onClick={() => onOpen(document.id)}
                >
                  <div className="workspace-document-thumbnail">
  <PDFThumbnail
    documentId={document.id}
    name={document.name}
  />
</div>

                  <strong title={document.name}>
                    {document.name}
                  </strong>

                  <small>
                    {formatFileSize(document.size)}
                  </small>
                </button>

                <button
                  className="workspace-remove-document"
                  onClick={() => onRemoveDocument(document.id)}
                >
                  Remove from workspace
                </button>
              </article>
            ))}
          </div>
        </section>
      ) : (
        <div className="recent-empty">
          <span className="dashboard-empty-icon">▤</span>

          <strong>This workspace is empty</strong>

          <p>Add existing PDFs from your library.</p>

          <button
            className="library-upload-button"
            onClick={() => setShowAddDocuments(true)}
          >
            Add PDFs
          </button>
        </div>
      )}
    </AppPageLayout>
  );
}


// ============================================
// PDF DOCUMENT VIEWER
// ============================================

function PDFViewer({
  documentData,
  savedPosition,
  savePosition
}) {
  const containerRef = useRef(null);

  const [pageData, setPageData] = useState([]);
  const [containerWidth, setContainerWidth] = useState(900);
  const [layoutReady, setLayoutReady] = useState(false);

  const restoredRef = useRef(false);


  // LOAD PAGE DIMENSIONS

  useEffect(() => {
    let active = true;

    async function preparePages() {
      try {
        const totalPages = documentData.pdf.numPages;

        const loadedPages = await Promise.all(
          Array.from(
            { length: totalPages },
            (_, index) =>
              documentData.pdf.getPage(index + 1)
          )
        );

        if (!active) return;

        setPageData(loadedPages);
        setLayoutReady(true);

      } catch (error) {
        console.error("Could not prepare PDF pages:", error);
      }
    }

    setPageData([]);
    setLayoutReady(false);
    restoredRef.current = false;

    preparePages();

    return () => {
      active = false;
    };
  }, [documentData]);


  // OBSERVE CONTAINER SIZE

  useEffect(() => {
    const container = containerRef.current;

    if (!container) return;

    const observer = new ResizeObserver(() => {
      setContainerWidth(
        Math.max(
          280,
          Math.min(container.clientWidth - 40, 1500)
        )
      );
    });

    observer.observe(container);

    return () => observer.disconnect();
  }, []);


  // RESTORE SCROLL POSITION

  useLayoutEffect(() => {
    const container = containerRef.current;

    if (
      !container ||
      !layoutReady ||
      pageData.length === 0 ||
      restoredRef.current
    ) {
      return;
    }

    let frame1;
    let frame2;

    frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        restoredRef.current = true;
        container.scrollTop = savedPosition || 0;
      });
    });

    return () => {
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
    };

  }, [
    layoutReady,
    pageData,
    containerWidth,
    savedPosition
  ]);


  // SAVE SCROLL POSITION

  function handleScroll(event) {
    if (!restoredRef.current) return;

    savePosition(
      documentData.id,
      event.currentTarget.scrollTop
    );
  }


  return (
    <div
      className="pdf-container"
      ref={containerRef}
      onScroll={handleScroll}
    >

      <div className="pdf-pages">

        {pageData.map((page, index) => (

          <PDFPage
            key={`${documentData.id}-${index}`}
            page={page}
            width={containerWidth}
            root={containerRef.current}
          />

        ))}

      </div>

    </div>
  );
}


// ============================================
// LOGIN SCREEN
// ============================================

function LoginScreen({ onLogin, error, loading }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  function handleSubmit(event) {
    event.preventDefault();
    onLogin(username, password);
  }

  return (
    <div className="login-screen">

      <form
        className="login-card"
        onSubmit={handleSubmit}
      >

        <h1>MultiPDF</h1>

        <p className="login-subtitle">
          Sign in to access your PDF library.
        </p>


        <label htmlFor="login-username">
          Username
        </label>

        <input
          id="login-username"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          required
          autoFocus
        />


        <label htmlFor="login-password">
          Password
        </label>

        <input
          id="login-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />


        {error && (
          <p className="login-error">
            {error}
          </p>
        )}


        <button
          className="login-button"
          type="submit"
          disabled={loading}
        >
          {loading ? "Signing in..." : "Sign in"}
        </button>

      </form>

    </div>
  );
}


// ============================================
// MAIN APPLICATION
// ============================================

export default function App() {

  const [documents, setDocuments] = useState([]);
  const [viewerDocuments, setViewerDocuments] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);

  const [viewerSource, setViewerSource] = useState("library");
  const [viewerReturnPage, setViewerReturnPage] = useState("library");

  const [authenticated, setAuthenticated] = useState(null);
  const [username, setUsername] = useState("");

  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [currentPage, setCurrentPage] = useState("dashboard");

  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [uploadProgress, setUploadProgress] = useState({
    percent: 0,
    fileName: ""
  });

  const fileInput = useRef(null);

  const positions = useRef(new Map());
  const positionTimers = useRef(new Map());

  const currentDocument =
    currentPage === "viewer"
      ? viewerDocuments[currentIndex]
      : documents[currentIndex];


  // WORKSPACE STATE

  const [workspaces, setWorkspaces] = useState([]);

  const [dashboardData, setDashboardData] = useState({
    stats: {
      documentCount: 0,
      storageUsed: 0,
      workspaceCount: 0
    },
    recentDocuments: []
  });

  const [activeWorkspaceId, setActiveWorkspaceId] = useState(null);
  const [workspaceDocuments, setWorkspaceDocuments] = useState([]);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [activeWorkspace, setActiveWorkspace] = useState(null);


  // ==========================================
  // CHECK EXISTING SESSION
  // ==========================================

  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const response = await apiRequest("/api/auth/me");
        const result = await response.json();

        if (!active) return;

        setAuthenticated(result.authenticated);
        setUsername(result.username || "");

      } catch (error) {
        if (!active) return;

        setAuthenticated(false);
        setLoginError(error.message);
      }
    }

    checkSession();

    return () => {
      active = false;
    };
  }, []);


  // ==========================================
  // LOAD WORKSPACE DATA
  // ==========================================

    async function loadWorkspaceData() {
      const response = await apiRequest("/api/workspaces");
      const result = await response.json();

      setWorkspaces(
        Array.isArray(result) ? result : []
      );
    }


  // ==========================================
  // LOAD DASHBOARD DATA
  // ==========================================

  async function loadDashboardData() {
    const response = await apiRequest("/api/dashboard");
    const result = await response.json();

    setDashboardData(result);
  }


  // ==========================================
  // OPEN WORKSPACE
  // ==========================================

  async function openWorkspace(id) {
  const workspace = workspaces.find(
    (item) => item.id === id
  );

  if (!workspace) {
    setError("Workspace not found.");
    return;
  }

  setWorkspaceLoading(true);
  setError("");

  try {
    const response = await apiRequest(
      `/api/workspaces/${encodeURIComponent(id)}/documents`
    );

    const result = await response.json();

    const records = Array.isArray(result)
      ? result
      : Array.isArray(result.documents)
        ? result.documents
        : [];

    // Load only PDFs assigned to this workspace.
    const loadedDocuments = await Promise.all(
      records.map(async (record) => {
        try {
          return await loadPDFDocument(record, id);
        } catch (error) {
          console.error(
            `Could not load ${record.name}:`,
            error
          );

          return {
            ...record,
            pdf: null,
            loadError: true
          };
        }
      })
    );

    setActiveWorkspace(workspace);
    setActiveWorkspaceId(id);
    setWorkspaceDocuments(loadedDocuments);

    // Keep workspace reading positions separate.
    loadedDocuments.forEach((doc) => {
      const key = `${id}:${doc.id}`;

      positions.current.set(
        key,
        Number(doc.scrollPosition) || 0
      );
    });

    await apiRequest(
      `/api/workspaces/${encodeURIComponent(id)}/open`,
      { method: "POST" }
    );

    setCurrentPage("workspace-detail");

  } catch (error) {
    setError(error.message);

  } finally {
    setWorkspaceLoading(false);
  }
}


  function openWorkspaceFromDashboard(id) {
    return openWorkspace(id);
  }


  // ==========================================
  // CREATE WORKSPACE
  // ==========================================

  async function createWorkspace(name, description) {
    try {
      const response = await apiRequest("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({
          name,
          description
        })
      });

      const result = await response.json();

      await loadWorkspaceData();
      await loadDashboardData();

      setError("");

      return result;

    } catch (error) {
      setError(error.message);
      return null;
    }
  }


  // ==========================================
  // RENAME WORKSPACE
  // ==========================================

  async function renameWorkspace(workspace) {
    const newName = window.prompt(
      "Enter the new workspace name:",
      workspace.name
    );

    if (newName === null) return;

    const cleanName = newName.trim();

    if (!cleanName) {
      setError("Workspace name cannot be empty.");
      return;
    }

    try {
      await apiRequest(
        `/api/workspaces/${encodeURIComponent(workspace.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            name: cleanName
          })
        }
      );

      await loadWorkspaceData();

      if (activeWorkspaceId === workspace.id) {
        setActiveWorkspace((previous) =>
          previous
            ? { ...previous, name: cleanName }
            : previous
        );
      }

      setError("");

    } catch (error) {
      setError(error.message);
    }
  }


  // ==========================================
  // DELETE WORKSPACE
  // ==========================================

  async function deleteWorkspace(workspace) {
    const confirmed = window.confirm(
      `Delete the workspace "${workspace.name}"?\n\nThe PDFs inside it will remain in your main library.`
    );

    if (!confirmed) return;

    try {
      await apiRequest(
        `/api/workspaces/${encodeURIComponent(workspace.id)}`,
        { method: "DELETE" }
      );

      if (activeWorkspaceId === workspace.id) {
        setActiveWorkspace(null);
        setActiveWorkspaceId(null);
        setWorkspaceDocuments([]);
        setCurrentPage("workspaces");
      }

      await loadWorkspaceData();
      await loadDashboardData();

      setError("");

    } catch (error) {
      setError(error.message);
    }
  }


  // ==========================================
  // ADD EXISTING PDFS TO A WORKSPACE
  // ==========================================

  async function addDocumentsToWorkspace(documentIds) {
  if (!activeWorkspaceId) return false;

  try {
    await apiRequest(
      `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/documents`,
      {
        method: "POST",
        body: JSON.stringify({ documentIds })
      }
    );

    const response = await apiRequest(
      `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/documents`
    );

    const result = await response.json();

    const records = Array.isArray(result)
      ? result
      : result.documents || [];

    const loadedDocuments = await Promise.all(
      records.map(async (record) => {
        try {
          return await loadPDFDocument(
            record,
            activeWorkspaceId
          );
        } catch (error) {
          console.error(
            `Could not load ${record.name}:`,
            error
          );

          return {
            ...record,
            pdf: null,
            loadError: true
          };
        }
      })
    );

    setWorkspaceDocuments(loadedDocuments);

    loadedDocuments.forEach((doc) => {
      positions.current.set(
        `${activeWorkspaceId}:${doc.id}`,
        Number(doc.scrollPosition) || 0
      );
    });

    await loadWorkspaceData();
    await loadDashboardData();

    setError("");
    return true;

  } catch (error) {
    setError(error.message);
    return false;
  }
}


  // ==========================================
  // REMOVE PDF FROM WORKSPACE ONLY
  // ==========================================

  async function removeDocumentFromWorkspace(documentId) {
    if (!activeWorkspaceId) return;

    const document = workspaceDocuments.find(
      (item) => item.id === documentId
    );

    const confirmed = window.confirm(
      `Remove "${document?.name || "this PDF"}" from this workspace?\n\nThe original PDF will remain in your library.`
    );

    if (!confirmed) return;

    try {
      await apiRequest(
        `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/documents/${encodeURIComponent(documentId)}`,
        { method: "DELETE" }
      );

      setWorkspaceDocuments((previous) =>
        previous.filter((item) => item.id !== documentId)
      );
      setViewerDocuments((previous) =>
  previous.filter((item) => item.id !== documentId)
);

      await loadWorkspaceData();
      await loadDashboardData();

      setError("");

    } catch (error) {
      setError(error.message);
    }
  }


  // ==========================================
  // LOAD DASHBOARD AND WORKSPACE DATA
  // ==========================================

  useEffect(() => {
    if (!authenticated) return;

    async function loadPageData() {
      try {
        await Promise.all([
          loadWorkspaceData(),
          loadDashboardData()
        ]);

      } catch (error) {
        setError(error.message);
      }
    }

    loadPageData();

  }, [authenticated]);


  // ==========================================
  // LOAD SAVED PDF LIBRARY AFTER LOGIN
  // ==========================================

 useEffect(() => {
  if (!authenticated) return;

  let active = true;

  async function loadLibrary() {
    setLoading(true);
    setError("");

    try {
      const response = await apiRequest("/api/files");
      const result = await response.json();

      if (!active) return;

      const records = result.files || [];

      // Metadata only. Do not download PDF contents.
      setDocuments(records);

      positions.current = new Map(
        records.map((doc) => [
          doc.id,
          Number(doc.scrollPosition) || 0
        ])
      );

      setCurrentIndex(0);

    } catch (error) {
      if (active) {
        setError(error.message);
      }

    } finally {
      if (active) {
        setLoading(false);
      }
    }
  }

  loadLibrary();

  return () => {
    active = false;
  };

}, [authenticated]);

  // ==========================================
  // LOGIN
  // ==========================================

  async function handleLogin(user, password) {
    setLoginLoading(true);
    setLoginError("");

    try {
      const response = await apiRequest("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: user,
          password
        })
      });

      const result = await response.json();

      setUsername(result.username);
      setAuthenticated(true);
      setCurrentPage("dashboard");

    } catch (error) {
      setLoginError(error.message);

    } finally {
      setLoginLoading(false);
    }
  }


  // ==========================================
  // LOGOUT
  // ==========================================

  async function handleLogout() {
    try {
      await apiRequest("/api/auth/logout", {
        method: "POST"
      });

    } catch (error) {
      console.error("Logout error:", error);
    }

    // Clear pending position-save timers.

    positionTimers.current.forEach((timer) => {
      clearTimeout(timer);
    });

    positionTimers.current.clear();

    setCurrentPage("library");
    setDocuments([]);
    setCurrentIndex(0);

    setAuthenticated(false);
    setUsername("");

    setSidebarOpen(false);

    setActiveWorkspace(null);
    setActiveWorkspaceId(null);
    setWorkspaceDocuments([]);

    setViewerDocuments([]);
    setViewerSource("library");
    setViewerReturnPage("library");

    positions.current.clear();
  }


  // ==========================================
  // UPLOAD PDFS WITH PROGRESS
  // ==========================================

  async function uploadPDFs(files) {
    const pdfFiles = Array.from(files).filter(
      (file) =>
        file.type === "application/pdf" ||
        file.name.toLowerCase().endsWith(".pdf")
    );

    if (!pdfFiles.length) {
      setError("Please select PDF files.");
      return;
    }

    if (pdfFiles.length > 30) {
      setError("You can upload a maximum of 30 PDFs at a time.");
      return;
    }

    setLoading(true);
    setError("");

    setUploadProgress({
      percent: 0,
      fileName: pdfFiles.length === 1
        ? pdfFiles[0].name
        : `Uploading ${pdfFiles.length} PDFs`
    });

    try {
      const formData = new FormData();

      pdfFiles.forEach((file) => {
        formData.append("files", file);
      });

      const result = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();

        xhr.open("POST", apiPath("files/upload"));
        xhr.withCredentials = true;

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            setUploadProgress({
              percent: Math.round(
                (event.loaded / event.total) * 100
              ),
              fileName: pdfFiles.length === 1
                ? pdfFiles[0].name
                : `Uploading ${pdfFiles.length} PDFs`
            });
          }
        };

        xhr.onload = () => {
          let data = {};

          try {
            data = JSON.parse(xhr.responseText);
          } catch {}

          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);

          } else {
            reject(
              new Error(
                data.error || `Upload failed (HTTP ${xhr.status}).`
              )
            );
          }
        };

        xhr.onerror = () => {
          reject(new Error("Network error during upload."));
        };

        xhr.onabort = () => {
          reject(new Error("Upload was cancelled."));
        };

        xhr.send(formData);
      });


      if (!Array.isArray(result.files)) {
        throw new Error(
          "The server returned an invalid upload response."
        );
      }


const uploadedDocuments = result.files || [];

const validDocuments = uploadedDocuments.filter(Boolean);

setDocuments((previous) => {
  const existingIds = new Set(
    previous.map((doc) => doc.id)
  );

  return [
    ...previous,
    ...validDocuments.filter(
      (doc) => !existingIds.has(doc.id)
    )
  ];
});


      await Promise.all([
        loadDashboardData(),
        loadWorkspaceData()
      ]);


      if (validDocuments.length !== result.files.length) {
        setError("Some uploaded PDFs could not be opened.");
      }


      setUploadProgress({
        percent: 100,
        fileName: "Upload complete"
      });

    } catch (error) {
      setError(error.message);

    } finally {
      setLoading(false);

      if (fileInput.current) {
        fileInput.current.value = "";
      }

      setTimeout(() => {
        setUploadProgress({
          percent: 0,
          fileName: ""
        });
      }, 1500);
    }
  }


  // ==========================================
  // REORDER DOCUMENTS AND SAVE ORDER
  // ==========================================

  async function reorderPDFs(sourceId, targetId) {
    if (
      !sourceId ||
      !targetId ||
      sourceId === targetId
    ) {
      return;
    }

    const previousDocuments = [...documents];
    const activeId = currentDocument?.id;

    const updatedDocuments = [...documents];

    const sourceIndex = updatedDocuments.findIndex(
      (doc) => doc.id === sourceId
    );

    const targetIndex = updatedDocuments.findIndex(
      (doc) => doc.id === targetId
    );

    if (sourceIndex === -1 || targetIndex === -1) return;

    const [movedDocument] = updatedDocuments.splice(
      sourceIndex,
      1
    );

    updatedDocuments.splice(
      targetIndex,
      0,
      movedDocument
    );

    setDocuments(updatedDocuments);

    setCurrentIndex(
      updatedDocuments.findIndex(
        (doc) => doc.id === activeId
      )
    );

    try {
      await apiRequest("/api/files/reorder", {
        method: "PUT",
        body: JSON.stringify({
          ids: updatedDocuments.map((doc) => doc.id)
        })
      });

    } catch (error) {
      setDocuments(previousDocuments);

      setCurrentIndex(
        previousDocuments.findIndex(
          (doc) => doc.id === activeId
        )
      );

      setError(error.message);
    }
  }


  // ==========================================
  // OPEN PDF
  // ==========================================

  async function openPDF(id) {
  const isWorkspaceViewer =
    currentPage === "workspace-detail" ||
    (currentPage === "viewer" && viewerSource === "workspace");

  const sourceDocuments = isWorkspaceViewer
    ? workspaceDocuments
    : documents;

  const index = sourceDocuments.findIndex(
    (doc) => doc.id === id
  );

  if (index === -1) {
    setError("This PDF could not be found.");
    return;
  }

  setError("");
  setSidebarOpen(false);

  try {
    let selectedDocument = sourceDocuments[index];

    // Workspace PDFs should already be loaded.
    // Library PDFs are loaded only when selected.
    if (!selectedDocument.pdf) {
      if (selectedDocument.loadError) {
        throw new Error(
          `Could not load ${selectedDocument.name}.`
        );
      }

      selectedDocument = await loadPDFDocument(
        selectedDocument,
        isWorkspaceViewer ? activeWorkspaceId : null
      );

      if (isWorkspaceViewer) {
        setWorkspaceDocuments((previous) =>
          previous.map((doc) =>
            doc.id === id ? selectedDocument : doc
          )
        );
      } else {
        setDocuments((previous) =>
          previous.map((doc) =>
            doc.id === id ? selectedDocument : doc
          )
        );
      }
    }

    const updatedSource = sourceDocuments.map((doc) =>
      doc.id === id ? selectedDocument : doc
    );

    setViewerDocuments(updatedSource);
    setCurrentIndex(index);

    setViewerSource(
      isWorkspaceViewer ? "workspace" : "library"
    );

    if (currentPage !== "viewer") {
      setViewerReturnPage(
        isWorkspaceViewer ? "workspace-detail" : currentPage
      );
    }

    setCurrentPage("viewer");

    const openedAt = new Date().toISOString();

    if (!isWorkspaceViewer) {
      setDocuments((previous) =>
        previous.map((doc) =>
          doc.id === id
            ? { ...doc, lastOpenedAt: openedAt }
            : doc
        )
      );
    }

    await apiRequest(
      `/api/files/${encodeURIComponent(id)}/open`,
      { method: "POST" }
    );

    await loadDashboardData();

  } catch (error) {
    setError(error.message);
  }
}


  // ==========================================
  // NEXT PDF
  // ==========================================

 function nextPDF() {
  if (currentIndex < viewerDocuments.length - 1) {
    openPDF(viewerDocuments[currentIndex + 1].id);
  }
}

  // ==========================================
  // PREVIOUS PDF
  // ==========================================

function previousPDF() {
  if (currentIndex > 0) {
    openPDF(viewerDocuments[currentIndex - 1].id);
  }
}


  // ==========================================
  // KEYBOARD SHORTCUTS
  // ==========================================

  useEffect(() => {
    function handleKeyboard(event) {
      if (currentPage !== "viewer") {
        return;
      }

      const target = event.target;

      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      ) {
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        nextPDF();
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        previousPDF();
      }

      if (
        event.key.toLowerCase() === "f" &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.();
        } else {
          document.exitFullscreen?.();
        }
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        fileInput.current?.click();
      }
    }

    window.addEventListener("keydown", handleKeyboard);

    return () => {
      window.removeEventListener("keydown", handleKeyboard);
    };

  }, [currentPage, currentIndex, documents]);


  // ==========================================
  // SAVE SCROLL POSITION
  // ==========================================

  function savePosition(id, position) {
  const isWorkspace = viewerSource === "workspace";

  const workspaceId = activeWorkspaceId;

  const positionKey = isWorkspace
    ? `${workspaceId}:${id}`
    : id;

  positions.current.set(positionKey, position);

  const existingTimer =
    positionTimers.current.get(positionKey);

  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const timer = setTimeout(async () => {
    try {
      const url = isWorkspace
        ? `/api/workspaces/${encodeURIComponent(workspaceId)}/documents/${encodeURIComponent(id)}/state`
        : `/api/files/${encodeURIComponent(id)}/position`;

      const body = isWorkspace
        ? { scrollPosition: position }
        : { position };

      await apiRequest(url, {
        method: "PUT",
        body: JSON.stringify(body)
      });

    } catch (error) {
      console.error(
        "Could not save reading position:",
        error
      );

    } finally {
      positionTimers.current.delete(positionKey);
    }

  }, 350);

  positionTimers.current.set(positionKey, timer);
}


  // ==========================================
  // REMOVE PDF FROM SERVER
  // ==========================================

  async function removePDF(index) {
    const removedDocument = documents[index];

    if (!removedDocument) return;

    try {
      await apiRequest(
        `/api/files/${encodeURIComponent(removedDocument.id)}`,
        { method: "DELETE" }
      );

      positions.current.delete(removedDocument.id);

      const timer = positionTimers.current.get(
        removedDocument.id
      );

      if (timer) {
        clearTimeout(timer);
        positionTimers.current.delete(removedDocument.id);
      }

      const updatedDocuments = documents.filter(
        (doc) => doc.id !== removedDocument.id
      );

      setDocuments(updatedDocuments);

      // Also remove it from the currently displayed workspace.
      setWorkspaceDocuments((previous) =>
        previous.filter(
          (doc) => doc.id !== removedDocument.id
        )
      );

      await Promise.all([
        loadDashboardData(),
        loadWorkspaceData()
      ]);

      if (updatedDocuments.length === 0) {
        setCurrentIndex(0);
        setCurrentPage("library");
        setSidebarOpen(false);
        return;
      }

      const activeId = currentDocument?.id;

      const newIndex = updatedDocuments.findIndex(
        (doc) => doc.id === activeId
      );

      if (newIndex !== -1) {
        setCurrentIndex(newIndex);

      } else {
        setCurrentIndex(
          Math.min(index, updatedDocuments.length - 1)
        );
      }

    } catch (error) {
      setError(error.message);
    }
  }


  // ==========================================
  // CLOSE SIDEBAR
  // ==========================================

  function closeSidebar() {
    document.activeElement?.blur();
    setSidebarOpen(false);
  }


  // ==========================================
  // INITIAL AUTH CHECK
  // ==========================================

  if (authenticated === null) {
    return (
      <div className="login-screen">
        <div className="login-loading">
          Loading MultiPDF...
        </div>
      </div>
    );
  }


  // ==========================================
  // LOGIN VIEW
  // ==========================================

  if (!authenticated) {
    return (
      <LoginScreen
        onLogin={handleLogin}
        error={loginError}
        loading={loginLoading}
      />
    );
  }


  // ==========================================
  // EMPTY VIEWER FALLBACK
  // ==========================================

  if (!currentDocument && currentPage === "viewer") {
    return (
      <>
        <LibraryPage
          documents={documents}
          username={username}
          onOpen={openPDF}
          onUpload={() => fileInput.current?.click()}
          onLogout={handleLogout}
          onNavigate={setCurrentPage}
          loading={loading}
          error={error}
        />

        <input
          ref={fileInput}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          hidden
          onChange={(event) => {
            uploadPDFs(event.target.files);
            event.target.value = "";
          }}
        />
      </>
    );
  }


  // ==========================================
  // DASHBOARD PAGE
  // ==========================================

  if (currentPage === "dashboard") {
    return (
      <>
        <DashboardPage
          documents={documents}
          dashboardData={dashboardData}
          workspaces={workspaces}
          username={username}
          onNavigate={setCurrentPage}
          onOpen={openPDF}
          onOpenWorkspace={openWorkspaceFromDashboard}
          onLogout={handleLogout}
          loading={loading}
          error={error}
        />

        <input
          ref={fileInput}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          hidden
          onChange={(event) => {
            uploadPDFs(event.target.files);
            event.target.value = "";
          }}
        />
      </>
    );
  }


  // ==========================================
  // LIBRARY PAGE
  // ==========================================

  if (currentPage === "library") {
    return (
      <>
        <LibraryPage
          documents={documents}
          username={username}
          onOpen={openPDF}
          onUpload={() => fileInput.current?.click()}
          onLogout={handleLogout}
          onNavigate={setCurrentPage}
          loading={loading}
          error={error}
        />

        {loading && uploadProgress.fileName && (
          <div className="upload-progress">

            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${uploadProgress.percent}%`
                }}
              />
            </div>

            <div className="progress-info">

              <span className="progress-filename">
                {uploadProgress.fileName}
              </span>

              <span className="progress-percent">
                {uploadProgress.percent}%
              </span>

            </div>

          </div>
        )}

        <input
          ref={fileInput}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          hidden
          onChange={(event) => {
            uploadPDFs(event.target.files);
            event.target.value = "";
          }}
        />
      </>
    );
  }


  // ==========================================
  // WORKSPACES PAGE
  // ==========================================

  if (currentPage === "workspaces") {
    return (
      <WorkspacesPage
        workspaces={workspaces}
        onCreate={createWorkspace}
        onOpen={openWorkspace}
        onRename={renameWorkspace}
        onDelete={deleteWorkspace}
        onNavigate={setCurrentPage}
        username={username}
        onLogout={handleLogout}
        loading={workspaceLoading}
        error={error}
      />
    );
  }


// ==========================================
// WORKSPACE DETAIL PAGE
// ==========================================

if (currentPage === "workspace-detail") {
  return (
    <WorkspaceDetailPage
      workspace={activeWorkspace}
      workspaceDocuments={workspaceDocuments}
      documents={documents}
      username={username}
      onNavigate={setCurrentPage}
      onLogout={handleLogout}
      onBack={() => setCurrentPage("workspaces")}
      onOpen={openPDF}
      onRemoveDocument={removeDocumentFromWorkspace}
      onAddDocuments={addDocumentsToWorkspace}
      loading={workspaceLoading}
      error={error}
    />
  );
}


  // ==========================================
  // MAIN PDF VIEWER
  // ==========================================

  return (
    <div className="app">

      <header className="toolbar">

        <button
          className="nav-button sidebar-toggle"
          onClick={() => setSidebarOpen((open) => !open)}
          aria-label="Toggle PDF sidebar"
          aria-expanded={sidebarOpen}
        >
          <svg viewBox="0 0 24 24">
            <rect
              x="3"
              y="4"
              width="18"
              height="16"
              rx="2"
            />
            <path d="M9 4v16" />
          </svg>
        </button>


        <button
          className="nav-button"
          onClick={previousPDF}
          disabled={currentIndex === 0}
          aria-label="Previous PDF"
        >
          <Arrow direction="left" />
        </button>


        <div className="filename">
          {currentDocument?.name}
        </div>


        <button
          className="nav-button"
          onClick={nextPDF}
          disabled={currentIndex === viewerDocuments.length - 1}
          aria-label="Next PDF"
        >
          <Arrow direction="right" />
        </button>


        {/* RETURN TO LIBRARY */}

        <button
          className="nav-button library-back-button"
          onClick={() => {
  closeSidebar();
  setCurrentPage(viewerReturnPage);
}}
          aria-label="Back to library"
          title="Back to library"
        >
          <svg viewBox="0 0 24 24">
            <rect
              x="3"
              y="4"
              width="18"
              height="16"
              rx="2"
            />
            <path d="M7 8h10M7 12h10M7 16h6" />
          </svg>
        </button>

      </header>


      <main className="viewer">


        {/* SIDEBAR BACKDROP */}

        {sidebarOpen && (
          <div
            className="sidebar-backdrop"
            onClick={closeSidebar}
          />
        )}


        {/* PDF SIDEBAR */}

        <aside
          className={`pdf-sidebar ${sidebarOpen ? "open" : ""}`}
          aria-hidden={!sidebarOpen}
          inert={!sidebarOpen}
        >

          <div className="sidebar-header">

            <span>Documents</span>

            <button
              className="sidebar-close"
              onClick={closeSidebar}
              aria-label="Close sidebar"
              tabIndex={sidebarOpen ? 0 : -1}
            >
              ×
            </button>

          </div>


          <div className="sidebar-file-list">

            {viewerDocuments.map((doc, index) => (

              <div
                key={doc.id}
                className={`pdf-file-card ${
                  index === currentIndex ? "active" : ""
                }`}
                draggable="true"

                onDragStart={(event) => {
                  event.dataTransfer.setData(
                    "text/plain",
                    doc.id
                  );

                  event.dataTransfer.effectAllowed = "move";

                  event.currentTarget.classList.add("dragging");
                }}

                onDragEnd={(event) => {
                  event.currentTarget.classList.remove("dragging");
                }}

                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}

                onDrop={(event) => {
                  event.preventDefault();

                  const sourceId =
                    event.dataTransfer.getData("text/plain");

                  reorderPDFs(sourceId, doc.id);
                }}
              >

                <div className="pdf-drag-handle">
                  ⠿
                </div>


                <button
                  className="pdf-file-select"
                  onClick={() => openPDF(doc.id)}
                  title={doc.name}
                >

                  <PDFThumbnail
                    documentId={doc.id}
                    name={doc.name}
                  />

                  <span className="pdf-file-name">
                    {doc.name}
                  </span>

                </button>


                <button
                  className="pdf-file-remove"
                  onClick={() => {
                            if (viewerSource === "workspace") {
                              removeDocumentFromWorkspace(doc.id);
                            } else {
                              const libraryIndex = documents.findIndex(
                                (item) => item.id === doc.id
                              );

                              removePDF(libraryIndex);
                            }
                          }}
                  aria-label={`Remove ${doc.name}`}
                  title="Remove PDF"
                >
                  ×
                </button>

              </div>

            ))}

          </div>


          {/* ADD PDFS */}

          <button
            className="sidebar-add-button"
            onClick={() => fileInput.current?.click()}
          >
            <span>+</span>
            Add PDFs
          </button>


          {/* SIDEBAR ACCOUNT */}

          <div className="sidebar-account">

            <span>{username}</span>

            <button onClick={handleLogout}>
              Log out
            </button>

          </div>

        </aside>


        {/* DOCUMENT STAGE */}

        <div
          className="document-stage"
          key={currentDocument.id}
        >

          <PDFViewer
            documentData={currentDocument}
            savedPosition={
              positions.current.get(
                viewerSource === "workspace"
                  ? `${activeWorkspaceId}:${currentDocument.id}`
                  : currentDocument.id
              ) || 0
            }
            savePosition={savePosition}
          />

        </div>


        {/* ERROR MESSAGE */}

        {error && (
          <div className="error-toast">
            {error}
          </div>
        )}


        {/* UPLOAD PROGRESS */}

        {loading && uploadProgress.fileName && (

          <div className="upload-progress">

            <div className="progress-track">

              <div
                className="progress-fill"
                style={{
                  width: `${uploadProgress.percent}%`
                }}
              />

            </div>


            <div className="progress-info">

              <span className="progress-filename">
                {uploadProgress.fileName}
              </span>

              <span className="progress-percent">
                {uploadProgress.percent}%
              </span>

            </div>

          </div>

        )}

      </main>


      {/* HIDDEN FILE INPUT */}

      <input
        ref={fileInput}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        hidden
        onChange={(event) => {
          uploadPDFs(event.target.files);
          event.target.value = "";
        }}
      />

    </div>
 );
}