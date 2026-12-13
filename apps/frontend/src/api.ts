export interface KartingSession {
  id: string;
  title: string;
  folder: string;
  run_at: string | null;
  track: string | null;
  video_path: string | null;
  youtube_source_url: string | null;
  main_video_source: 'auto' | 'session' | 'youtube' | null;
  layout_id: string;
  overlay_layout: OverlayWidget[];
  gpx_offset_seconds: number;
  duration_seconds: number | null;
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

export interface OverlayWidget {
  id: string;
  metric: string;
  x: number;
  y: number;
  size: number;
  width?: number;
  height?: number;
  color: string;
  visible: boolean;
  show_label?: boolean;
  show_unit?: boolean;
  background?: boolean;
  variant?: 'value' | 'gauge' | 'speedometer' | 'arc' | 'radial' | 'digital' | 'compass' | 'bar' | 'chart' | 'asi';
  text_align?: 'left' | 'center' | 'right';
  name?: string;
  group_name?: string;
}

export interface Candidates {
  videos: { path: string; name: string }[];
  osvs: { path: string; name: string }[];
  csvs: { path: string; name: string }[];
}

export interface MediaVideo {
  path: string;
  name: string;
  size: number | null;
  modified_at: string;
  local_exists: boolean;
  in_use: boolean;
  upload: { id: string; status: 'queued' | 'uploading' | 'uploaded' | 'failed' | 'deleted'; progress: number; video_id: string | null; error: string | null } | null;
}

export interface AppVersion {
  version: string;
  build_date: string;
  build_number: number;
  release_notes_url?: string | null;
}

export interface TelemetryPoint {
  timestamp: string | null;
  latitude: number | null;
  longitude: number | null;
  elevation: number | null;
  values: Record<string, number | string>;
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

async function uploadYoutubeCookies(file: File): Promise<void> {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch('/api/youtube/download-cookies', { method: 'POST', credentials: 'same-origin', body: form });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail ?? `Erreur ${response.status}`);
  }
}

export const api = {
  version: () => request<AppVersion>('/api/version', { cache: 'no-store' }),
  me: () => request<{ email: string }>('/api/auth/me'),
  login: (email: string, password: string) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  sessions: () => request<KartingSession[]>('/api/sessions'),
  mediaVideos: () => request<MediaVideo[]>('/api/media/videos'),
  deleteMediaVideo: (path: string) => request<void>('/api/media/videos', { method: 'DELETE', body: JSON.stringify({ path }) }),
  deleteYouTubeVideo: (uploadId: string) => request<void>(`/api/media/youtube-uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }),
  uploadMediaVideo: (data: { path: string; title: string; description: string; privacy: string }) =>
    request<{ id: string; status: string }>('/api/media/youtube-uploads', { method: 'POST', body: JSON.stringify(data) }),
  deleteSession: (id: string) => request<void>(`/api/sessions/${id}`, { method: 'DELETE' }),
  importCsv: uploadCsv,
  candidates: (id: string) => request<Candidates>(`/api/sessions/${id}/candidates`),
  sources: (id: string, data: { video_path: string | null; osv_paths: string[]; csv_path: string | null }) =>
    request<KartingSession>(`/api/sessions/${id}/sources`, { method: 'PATCH', body: JSON.stringify(data) }),
  sessionDetails: (id: string, data: { run_at: string | null; track: string | null }) =>
    request<KartingSession>(`/api/sessions/${id}/details`, { method: 'PATCH', body: JSON.stringify(data) }),
  render: (id: string, data?: { publish_to_youtube: boolean; title?: string; description?: string; privacy?: string }) => request<KartingSession>(`/api/sessions/${id}/render`, { method: 'POST', body: JSON.stringify(data ?? { publish_to_youtube: false }) }),
  cancelRender: (id: string) => request<KartingSession>(`/api/sessions/${id}/render`, { method: 'DELETE' }),
  overlayLayouts: () => request<{ layouts: { id: string; name: string }[] }>('/api/overlay/layouts'),
  globalOverlayLayout: () => request<GlobalOverlayLayout>('/api/overlay/layout/default'),
  saveGlobalOverlayLayout: (data: GlobalOverlayLayout) => request<GlobalOverlayLayout>('/api/overlay/layout/default', { method: 'PUT', body: JSON.stringify(data) }),
  telemetry: (id: string) => request<{ start_time: string | null; points: TelemetryPoint[]; gpx_offset_seconds: number }>(`/api/sessions/${id}/telemetry`),
  videoOverlay: (id: string, data: { youtube_source_url: string | null; main_video_source?: KartingSession['main_video_source']; layout_id?: string | null; overlay_layout?: OverlayWidget[] | null; gpx_offset_seconds: number }) =>
    request<KartingSession>(`/api/sessions/${id}/video-overlay`, { method: 'PATCH', body: JSON.stringify(data) }),
  youtube: () => request<{ connected: boolean; channel: string | null }>('/api/youtube/status'),
  youtubeAuthorize: () => request<{ url: string }>('/api/youtube/authorize'),
  youtubeCookies: uploadYoutubeCookies,
  upload: (id: string, data: { title: string; description: string; privacy: string }) =>
    request<KartingSession>(`/api/sessions/${id}/youtube`, { method: 'POST', body: JSON.stringify(data) }),
  cancelUpload: (id: string) => request<KartingSession>(`/api/sessions/${id}/youtube`, { method: 'DELETE' }),
};

export interface GlobalOverlayLayout {
  layout_id: string;
  overlay_layout: OverlayWidget[];
  main_video_source: 'auto' | 'session' | 'youtube';
}
