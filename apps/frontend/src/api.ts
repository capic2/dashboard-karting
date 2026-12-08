export interface KartingSession {
  id: string;
  title: string;
  folder: string;
  run_at: string | null;
  track: string | null;
  video_path: string | null;
  osv_paths: string[];
  csv_path: string | null;
  video_url: string | null;
  output_url: string | null;
  render_status: 'ready' | 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  render_progress: number;
  render_message: string | null;
  youtube_status: 'not_uploaded' | 'queued' | 'uploading' | 'uploaded' | 'failed' | 'cancelled';
  youtube_video_id: string | null;
  youtube_title: string | null;
  youtube_error: string | null;
  youtube_progress: number;
  created_at: string | null;
  ready_to_render: boolean;
}

export interface Candidates {
  videos: { path: string; name: string }[];
  osvs: { path: string; name: string }[];
  csvs: { path: string; name: string }[];
}

export interface AppVersion {
  version: string;
  build_date: string;
  build_number: number;
  release_notes_url?: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail ?? `Erreur ${response.status}`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

async function uploadCsv(file: File): Promise<KartingSession> {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch('/api/import/csv', { method: 'POST', credentials: 'same-origin', body: form });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail ?? `Erreur ${response.status}`);
  }
  return response.json() as Promise<KartingSession>;
}

export const api = {
  version: () => request<AppVersion>('/api/version'),
  me: () => request<{ email: string }>('/api/auth/me'),
  login: (email: string, password: string) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  sessions: () => request<KartingSession[]>('/api/sessions'),
  deleteSession: (id: string) => request<void>(`/api/sessions/${id}`, { method: 'DELETE' }),
  scan: () => request<{ videos_scanned: number }>('/api/scan', { method: 'POST' }),
  importCsv: uploadCsv,
  candidates: (id: string) => request<Candidates>(`/api/sessions/${id}/candidates`),
  sources: (id: string, data: { video_path: string | null; osv_paths: string[]; csv_path: string | null }) =>
    request<KartingSession>(`/api/sessions/${id}/sources`, { method: 'PATCH', body: JSON.stringify(data) }),
  sessionDetails: (id: string, data: { run_at: string | null; track: string | null }) =>
    request<KartingSession>(`/api/sessions/${id}/details`, { method: 'PATCH', body: JSON.stringify(data) }),
  render: (id: string) => request<KartingSession>(`/api/sessions/${id}/render`, { method: 'POST' }),
  cancelRender: (id: string) => request<KartingSession>(`/api/sessions/${id}/render`, { method: 'DELETE' }),
  youtube: () => request<{ connected: boolean; channel: string | null }>('/api/youtube/status'),
  youtubeAuthorize: () => request<{ url: string }>('/api/youtube/authorize'),
  upload: (id: string, data: { title: string; description: string; privacy: string }) =>
    request<KartingSession>(`/api/sessions/${id}/youtube`, { method: 'POST', body: JSON.stringify(data) }),
  cancelUpload: (id: string) => request<KartingSession>(`/api/sessions/${id}/youtube`, { method: 'DELETE' }),
};
