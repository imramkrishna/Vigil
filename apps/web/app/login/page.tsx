"use client";

import { useState, type SubmitEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, Mail } from "lucide-react";
import { AuthDivider, AuthShell } from "@/components/auth/AuthShell";
import { GitHubSignInButton } from "@/components/auth/GitHubSignInButton";
import { useRedirectIfSignedIn } from "@/components/auth/useRedirectIfSignedIn";
import { Field, TextInput } from "@/components/ui/form";
import { Notice } from "@/components/ui/Notice";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { VigilLoader } from "@/components/VigilLoader";
import { signInEmail } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const checkingSession = useRedirectIfSignedIn();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await signInEmail(email, password);
      setPassword("");
      router.replace("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid email or password.");
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingSession) {
    return <VigilLoader variant="fullscreen" label="Checking session…" className="bg-ink" />;
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in to your Vigil workspace."
      footer={
        <>
          New to Vigil?{" "}
          <Link href="/signup" className="font-medium text-fg-strong underline decoration-accent underline-offset-4">
            Create a workspace
          </Link>
        </>
      }
    >
      <GitHubSignInButton disabled={submitting} onError={setError} />
      <AuthDivider />

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Email" htmlFor="email">
          <TextInput
            id="email"
            type="email"
            icon={Mail}
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
          />
        </Field>
        <Field label="Password" htmlFor="password">
          <PasswordInput
            id="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>

        {error && <Notice tone="error">{error}</Notice>}

        <button type="submit" disabled={submitting} className="btn btn-primary btn-lg w-full">
          {submitting && <LoaderCircle className="h-4 w-4 animate-spin" />}
          {submitting ? "Signing in…" : "Log in"}
        </button>
      </form>
    </AuthShell>
  );
}
