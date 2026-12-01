"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getMe } from "@/lib/api";

/** Sends signed-in users to the dashboard. Returns true while the session check runs. */
export function useRedirectIfSignedIn(): boolean {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    getMe().then((user) => {
      if (!active) return;
      if (user) router.replace("/dashboard");
      else setChecking(false);
    });
    return () => {
      active = false;
    };
  }, [router]);

  return checking;
}
