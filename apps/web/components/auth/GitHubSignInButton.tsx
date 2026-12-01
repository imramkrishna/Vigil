"use client";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { GitHubIcon } from "@/components/Icons";
import { signInWithGitHub } from "@/lib/api";

export function GitHubSignInButton({
  disabled,
  onError,
}: {
  disabled?: boolean;
  onError: (message: string) => void;
}) {
  const [redirecting, setRedirecting] = useState(false);

  const signIn = async () => {
    setRedirecting(true);
    try {
      await signInWithGitHub();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not start GitHub sign-in.");
      setRedirecting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={signIn}
      disabled={disabled || redirecting}
      className="btn btn-outline btn-lg w-full"
    >
      {redirecting ? (
        <LoaderCircle className="h-4 w-4 animate-spin" />
      ) : (
        <GitHubIcon className="h-4 w-4" />
      )}
      {redirecting ? "Redirecting to GitHub…" : "Continue with GitHub"}
    </button>
  );
}
