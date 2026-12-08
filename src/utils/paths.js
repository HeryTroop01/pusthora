const BASE_PATH = import.meta.env.BASE_URL;

export function appPath(path = "") {
  const cleanPath = path.replace(/^\/+/, "");
  return `${BASE_PATH}${cleanPath}`;
}

export function apiPath(path = "") {
  const cleanPath = path.replace(/^\/+/, "");
  return appPath(`api/${cleanPath}`);
}