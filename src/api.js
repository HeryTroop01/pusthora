const API_BASE = "/api";

async function request(endpoint, options = {}) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    credentials: "include",
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...options.headers
    }
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));

    throw new Error(
      data.error || `Request failed: ${response.status}`
    );
  }

  if (response.status === 204) return null;

  return response.json();
}

export const api = {
  // Authentication
  checkLogin: () => request("/auth/me"),

  login: (username, password) =>
    request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password })
    }),

  logout: () =>
    request("/auth/logout", {
      method: "POST"
    }),

  // Workspaces
  getWorkspaces: () =>
    request("/workspaces"),

  createWorkspace: (name, description = "") =>
    request("/workspaces", {
      method: "POST",
      body: JSON.stringify({ name, description })
    }),

  updateWorkspace: (id, data) =>
    request(`/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data)
    }),

  deleteWorkspace: (id) =>
    request(`/workspaces/${id}`, {
      method: "DELETE"
    }),

  openWorkspace: (id) =>
    request(`/workspaces/${id}/open`, {
      method: "POST"
    }),

  getWorkspaceDocuments: (id) =>
    request(`/workspaces/${id}/documents`),

  addDocumentsToWorkspace: (id, documentIds) =>
    request(`/workspaces/${id}/documents`, {
      method: "POST",
      body: JSON.stringify({ documentIds })
    }),

  removeDocumentFromWorkspace: (workspaceId, documentId) =>
    request(`/workspaces/${workspaceId}/documents/${documentId}`, {
      method: "DELETE"
    }),

  reorderWorkspaceDocuments: (id, ids) =>
    request(`/workspaces/${id}/documents/reorder`, {
      method: "PUT",
      body: JSON.stringify({ ids })
    }),

  saveWorkspacePosition: (workspaceId, documentId, scrollPosition) =>
    request(
      `/workspaces/${workspaceId}/documents/${documentId}/state`,
      {
        method: "PUT",
        body: JSON.stringify({ scrollPosition })
      }
    ),

  // Central PDF library
  getFiles: () =>
    request("/files"),

  uploadFiles: (formData) =>
    request("/files/upload", {
      method: "POST",
      body: formData
    }),

  deleteFile: (id) =>
    request(`/files/${id}`, {
      method: "DELETE"
    }),

  getPDFContentURL: (id) =>
    `${API_BASE}/files/${id}/content`,

  getWorkspacePDFContentURL: (workspaceId, documentId) =>
    `${API_BASE}/workspaces/${workspaceId}/documents/${documentId}/content`
};