import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  const configuredBase = env.VITE_BASE_PATH || "/";
  const basePath = configuredBase === "/"
    ? ""
    : `/${configuredBase.replace(/^\/+|\/+$/g, "")}`;

  const base = basePath ? `${basePath}/` : "/";

  const allowedHosts = (env.VITE_ALLOWED_HOSTS || "")
    .split(",")
    .map(host => host.trim())
    .filter(Boolean);

  const port = Number(env.PORT) || 3000;

  return {
    base,
    plugins: [react()],

    server: {
      proxy: {
        [`${basePath}/api`]: {
          target: `http://127.0.0.1:${port}`,
          changeOrigin: true,
          rewrite: path => path.slice(basePath.length)
        }
      },

      allowedHosts
    }
  };
});
