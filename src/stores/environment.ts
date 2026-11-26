// Environment detection runs once per app start; every module reads the cached result.
import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { Environment } from "../types/system";

let cached: Promise<Environment> | null = null;

export function loadEnvironment(): Promise<Environment> {
  cached ??= api.environment().catch((e) => {
    cached = null;
    throw e;
  });
  return cached;
}

export function useEnvironment(): { env: Environment | null; error: string | null } {
  const [env, setEnv] = useState<Environment | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadEnvironment()
      .then((e) => alive && setEnv(e))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);
  return { env, error };
}
