import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  const base = env.VITE_BASE_PATH || "/";
  const basePath = base === "/"
    ? ""
    : `/${base.replace(/^\/+|\/+$/g, "")}`;

  const allowedHosts = (env.VITE_ALLOWED_HOSTS || "")
    .split(",")
    .map(host => host.trim())
    .filter(Boolean);

  return {
    base,

    plugins: [react()],

    server: {
      host: "0.0.0.0",
      allowedHosts,

      hmr: {
        clientPort: 443,
        protocol: "wss"
      },

      proxy: {
        [`${basePath}/api`]: {
          target: "http://127.0.0.1:3000",
          changeOrigin: true,

          rewrite: (path) =>
            path.slice(basePath.length)
        }
      }
    }
  };
});
