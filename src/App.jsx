
import html2pdf from "html2pdf.js";
import { createRoot } from "react-dom/client";
import "@fontsource/noto-sans-devanagari/400.css";
import "@fontsource/noto-sans-devanagari/700.css";
import { Children, isValidElement, useEffect, useMemo, useState, useId, useRef } from "react";
import ReactMarkdown from "react-markdown";
import UnifiedLearning from "./UnifiedLearning.jsx";
import { summarizeQuizPerformance } from "../lib/quiz-analytics.js";
import { gradeQuiz } from "../lib/quiz-utils.js";
import { mergeTranscriptSources } from "../lib/source-merger.js";

import {
  FiBookOpen,
  FiGrid,
  FiClock,
  FiBookmark,
  FiSettings,
  FiSearch,
  FiSliders,
  FiSun,
  FiMoon,
  FiBell,
  FiYoutube,
  FiFileText,
  FiGitBranch,
  FiZap,
  FiDownload,

  FiCheckCircle,
  FiCalendar,
  FiTarget,
  FiMenu,
  FiX,
  FiArrowLeft
} from "react-icons/fi";


function StyledSelect({ value, defaultValue = "", onChange, children, disabled = false, className = "", id, "aria-label": ariaLabel }) {
  const [internalValue, setInternalValue] = useState(String(defaultValue));
  const selectedValue = value !== undefined ? String(value) : internalValue;
  const options = Children.toArray(children)
    .filter((child) => isValidElement(child) && child.type === "option")
    .map((child, index) => ({
      key: child.key || `${child.props.value ?? index}-${index}`,
      value: String(child.props.value ?? ""),
      label: child.props.children,
      disabled: Boolean(child.props.disabled)
    }));
  const selectedOption = options.find((option) => option.value === selectedValue) || options[0];

  return (
    <details className={`app-custom-select ${className}`} aria-disabled={disabled || undefined}>
      <summary
        id={id}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={undefined}
        onClick={(event) => {
          if (disabled) event.preventDefault();
        }}
      >
        <span className="app-custom-select-value">{selectedOption?.label ?? "Choose an option"}</span>
        <span className="app-custom-select-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div className="app-custom-select-menu" role="listbox" aria-label={ariaLabel}>
        {options.map((option) => (
          <button
            type="button"
            role="option"
            aria-selected={option.value === selectedValue}
            className={option.value === selectedValue ? "is-selected" : ""}
            key={option.key}
            disabled={disabled || option.disabled}
            onClick={(event) => {
              if (value === undefined) setInternalValue(option.value);
              onChange?.({ target: { value: option.value } });
              const details = event.currentTarget.closest("details");
              if (details) details.open = false;
            }}
          >
            <span>{option.label}</span>
            {option.value === selectedValue && <FiCheckCircle aria-hidden="true" />}
          </button>
        ))}
      </div>
    </details>
  );
}

function MermaidDiagram({ chart, onRenderError }) {
  const generatedId = useId();
  const containerId = `mermaid-${generatedId.replace(/:/g, "")}`;
  const [svg, setSvg] = useState("");
  const [renderError, setRenderError] = useState("");

  // Convert escaped line-break sequences from AI output into real newlines.
  // Do not split on repeated spaces: spaces may be part of Mermaid node labels.
  const normalizedChart = String(chart || "")
    .replace(/\\{1,2}r\\{1,2}n/gi, "\n")
    .replace(/\\{1,2}[nr]/gi, "\n")
    .replace(/\\{1,2}t/gi, "  ")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    // AI sometimes appends Markdown sections directly to the final Mermaid statement.
    .replace(/\s*---+\s*#{1,6}\s+.*$/s, "")
    .replace(/\n\s*#{1,6}\s+.*$/s, "")
    .trim()
    .split("\n")
    .map((line) => line.replace(/[ \\t]+$/, ""))
    .filter(Boolean)
    // Separate accidentally concatenated flowchart statements.
    .flatMap((line) => line.replace(/\]\s+(?=[A-Za-z][\w-]*\s*(?:\[|-->|---))/g, "]\n").split("\n"))
    // Drop a dangling final edge left behind when an appended Markdown heading was cut off.
    .filter((line, index, lines) => !(index === lines.length - 1 && /^[A-Za-z][\w-]*\s*(?:-->|---|-.->|==>|~~~)\s*$/.test(line.trim())))
    .map((line) => line.replace(/\b([A-Za-z][\w-]*)\[([^\]\n]*[():&][^\]\n]*)\]/g, (_, id, label) => id + '["' + label.replace(/"/g, "'") + '"]'))
    .join("\n");

  useEffect(() => {
    let cancelled = false;

    async function renderDiagram() {
      try {
        setRenderError("");
        setSvg("");
        const mermaidModule = await import(
          /* @vite-ignore */ "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs"
        );
        const mermaid = mermaidModule.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "default",
          flowchart: { htmlLabels: false, curve: "basis" }
        });
        const result = await mermaid.render(containerId, normalizedChart);
        if (!cancelled) setSvg(result.svg);
      } catch (error) {
        console.error("Mermaid diagram rendering failed:", error);
        if (!cancelled) {
          setRenderError(typeof onRenderError === "function" ? "Diagram preview needs correction. Generating valid Mermaid code..." : "Diagram could not be rendered. Please try generating it again.");
          if (typeof onRenderError === "function") onRenderError(normalizedChart, error?.message || "Mermaid rendering failed.");
        }
      }
    }

    renderDiagram();
    return () => { cancelled = true; };
  }, [normalizedChart, containerId]);

  if (renderError) {
    return <div className="diagram-error" role="status">{renderError}</div>;
  }

  return (
    <div className="mermaid-diagram" aria-label="Generated diagram">
      {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="diagram-loading">Rendering diagram...</div>}
    </div>
  );
}

const generatedImageCache = new Map();

function GeneratedImage({ prompt }) {
  const [image, setImage] = useState("");
  const [status, setStatus] = useState("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    const cacheKey = String(prompt || "").trim().slice(0, 1200);

    async function createImage() {
      try {
        let imagePromise = generatedImageCache.get(cacheKey);
        if (!imagePromise) {
          imagePromise = (async () => {
            const response = await fetch("/api/generate-image", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ prompt: cacheKey })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || "Image generation failed.");
            if (!data.image || !data.mimeType) throw new Error("Image provider returned no image.");
            return "data:" + data.mimeType + ";base64," + data.image;
          })();
          if (generatedImageCache.size >= 8) {
            const oldestKey = generatedImageCache.keys().next().value;
            if (oldestKey !== cacheKey) generatedImageCache.delete(oldestKey);
          }
          generatedImageCache.set(cacheKey, imagePromise);
        }

        const imageData = await imagePromise;
        if (!active) return;
        setImage(imageData);
        setStatus("ready");
      } catch (error) {
        generatedImageCache.delete(cacheKey);
        if (active) {
          setMessage(error.message || "Could not generate this image.");
          setStatus("error");
        }
      }
    }

    createImage();
    return () => { active = false; };
  }, [prompt]);

  if (status === "loading") return <div className="generated-image-status" aria-live="polite">Creating illustration…</div>;
  // Image-provider quota/configuration errors must never be printed inside the study answer.
  // Keep the generated text readable when an optional illustration cannot be created.
  if (status === "error") {
    console.warn("[NoteMap AI] Optional illustration was not generated:", message);
    return null;
  }
  return <figure className="generated-image-figure"><img src={image} alt={prompt || "AI-generated educational illustration"} /><figcaption>AI-generated educational visual</figcaption></figure>;
}

function MarkdownWithDiagrams({ children }) {
  let generatedImageCount = 0;
  return (
    <ReactMarkdown components={{
      code({ className, children: codeChildren, ...props }) {
        const match = /language-(\w+)/.exec(className || "");
        const code = String(codeChildren).replace(/\n$/, "");
        if (match?.[1]?.toLowerCase() === "mermaid") return <MermaidDiagram chart={code} />;
        return <code className={`markdown-code ${className || ""}`} {...props}>{codeChildren}</code>;
      },
      pre({ children, ...props }) {
        return <pre className="markdown-code-block" {...props}>{children}</pre>;
      },
      img({ src, alt, ...props }) {
        if (src === "generate-image" || src === "notemap-ai-image") {
          generatedImageCount += 1;
          return generatedImageCount <= 2 ? <GeneratedImage prompt={alt} /> : null;
        }
        return <img src={src} alt={alt || ""} loading="lazy" {...props} />;
      }
    }}>
      {children}
    </ReactMarkdown>
  );
}

async function waitForPdfVisuals(container, timeoutMs = 65000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const pendingImages = container.querySelectorAll(".generated-image-status");
    const pendingDiagrams = container.querySelectorAll(".diagram-loading");
    if (!pendingImages.length && !pendingDiagrams.length) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const images = Array.from(container.querySelectorAll("img"));
  await Promise.all(images.map((img) => {
    if (img.complete && img.naturalWidth > 0) return Promise.resolve();
    if (typeof img.decode === "function") return img.decode().catch(() => undefined);
    return new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = resolve;
      setTimeout(resolve, 5000);
    });
  }));

  // Allow React and html2canvas to observe the final SVG/image layout.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}


function formatPastedQuestion(text) {
  const raw = String(text || "").trim();
  const unwrapped = raw.replace(/&#x20;/gi, " ").trim().replace(/^\*\*(.*?)\*\*$/s, "$1").trim();
  const looksLikeCode = /(?:\b(?:const|let|var|function|return|console\.log)\b|=>)/.test(unwrapped) && /[{};]/.test(unwrapped);
  if (!looksLikeCode || unwrapped.includes("\n")) return text;

  let output = "";
  let indent = 0;
  let parenDepth = 0;
  let quote = "";
  let escaped = false;
  const pad = () => "  ".repeat(Math.max(0, indent));
  const trimLineEnd = () => { output = output.replace(/[ \t]+$/, ""); };
  const newline = () => {
    trimLineEnd();
    if (!output.endsWith("\n")) output += "\n";
    output += pad();
  };

  for (let i = 0; i < unwrapped.length; i += 1) {
    const char = unwrapped[i];
    if (quote) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"' || char === "\`") {
      quote = char;
      output += char;
      continue;
    }
    if (char === "(") parenDepth += 1;
    if (char === ")") parenDepth = Math.max(0, parenDepth - 1);
    if (char === "{") {
      output += "{";
      indent += 1;
      newline();
    } else if (char === "}") {
      trimLineEnd();
      if (!output.endsWith("\n")) output += "\n";
      indent = Math.max(0, indent - 1);
      output += pad() + "}";
      const next = unwrapped.slice(i + 1).match(/^\s*(.)/)?.[1];
      if (next !== ")" && next !== ";" && next !== "," && next !== ".") newline();
    } else if (char === ";" && parenDepth === 0) {
      output += ";";
      newline();
    } else if (/\s/.test(char)) {
      if (!output.endsWith(" ") && !output.endsWith("\n")) output += " ";
    } else {
      output += char;
    }
  }
  return output.trim();
}

function splitQuestionAnswerSections(markdown) {
  const lines = String(markdown || "").split("\n");
  const sections = [];
  let current = null;
  const questionHeading = /^\s{0,3}(?:#{1,3}\s*)?(Q(?:uestion)?\s*#?\s*\d+|Question\s+\d+)(?:\s*[:.)\-–—]?\s*)(.*)$/i;

  for (const line of lines) {
    const match = line.match(questionHeading);
    if (match) {
      if (current) sections.push(current);
      const label = (match[1] + (match[2] ? " " + match[2] : "")).trim();
      current = { label, content: line };
    } else if (current) {
      current.content += "\n" + line;
    } else if (line.trim()) {
      current = { label: "Introduction", content: line };
    }
  }

  if (current) sections.push(current);
  if (!sections.length) return [];
  if (sections.length === 1 && sections[0].label === "Introduction") {
    return [{ label: "Complete answer", content: sections[0].content }];
  }
  return sections.map((section, index) => ({
    ...section,
    label: section.label === "Introduction" ? "Overview" : section.label,
    id: "question-answer-" + index
  }));
}

function getAuthErrorMessage(error, fallback = "Authentication service is temporarily unavailable. Please try again.") {
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && typeof error.message === "string" && error.message.trim()) return error.message;
  if (error && typeof error === "object") {
    for (const key of ["message", "error", "details", "reason"]) {
      const value = error[key];
      if (typeof value === "string" && value.trim()) return value;
      if (value && typeof value === "object" && typeof value.message === "string" && value.message.trim()) return value.message;
    }
  }
  return fallback;
}

export default function App() {
  const [authStatus, setAuthStatus] = useState("checking");
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState("");
  const [pdfPreviewTitle, setPdfPreviewTitle] = useState("");
  const [pdfPaywallOpen, setPdfPaywallOpen] = useState(false);
  const [pdfPaywallHash, setPdfPaywallHash] = useState("");
  const [pdfPaywallTitle, setPdfPaywallTitle] = useState("");
  const [pdfPaywallFilename, setPdfPaywallFilename] = useState("notemap-study-notes.pdf");
  const [pdfPaywallBlob, setPdfPaywallBlob] = useState(null);
  const [pdfPaywallPreviewUrl, setPdfPaywallPreviewUrl] = useState("");
  const [pdfPaywallBusy, setPdfPaywallBusy] = useState(false);
  const [pdfPaywallMessage, setPdfPaywallMessage] = useState("");
  const [authUser, setAuthUser] = useState(null);
  const [workspaceSyncStatus, setWorkspaceSyncStatus] = useState("idle");
  const [workspaceSyncRetry, setWorkspaceSyncRetry] = useState(0);
  const workspaceRevisionRef = useRef(0);
  const [authMode, setAuthMode] = useState("login");
  const [authResetToken, setAuthResetToken] = useState("");
  const googleButtonRef = useRef(null);
  const [authName, setAuthName] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [pendingAuthPage, setPendingAuthPage] = useState("");
  const [proCheckoutInfo, setProCheckoutInfo] = useState(null);
  const [proPaymentBusy, setProPaymentBusy] = useState(false);
  const [proPaymentMessage, setProPaymentMessage] = useState("");
  const [proPaymentHistory, setProPaymentHistory] = useState([]);
  const isProActive = Boolean(authUser?.plan === "pro" && authUser?.subscriptionStatus === "active");

  useEffect(() => {
    if (!authModalOpen || authMode !== "login") return undefined;
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (!clientId) {
      setAuthError("Google sign-in is not configured. Add VITE_GOOGLE_CLIENT_ID and GOOGLE_CLIENT_ID.");
      return undefined;
    }

    let cancelled = false;
    const mountGoogleButton = async () => {
      try {
        if (!window.google?.accounts?.id) {
          await new Promise((resolve, reject) => {
            let script = document.querySelector("script[data-google-identity]");
            if (script) {
              if (script.dataset.loaded === "true" && window.google?.accounts?.id) return resolve();
              script.addEventListener("load", resolve, { once: true });
              script.addEventListener("error", () => reject(new Error("Unable to load Google sign-in. Check your network or content blocker.")), { once: true });
              return;
            }
            script = document.createElement("script");
            script.src = "https://accounts.google.com/gsi/client";
            script.async = true;
            script.defer = true;
            script.dataset.googleIdentity = "true";
            script.onload = () => { script.dataset.loaded = "true"; resolve(); };
            script.onerror = () => reject(new Error("Unable to load Google sign-in. Check your network or content blocker."));
            document.head.appendChild(script);
          });
        }
        if (cancelled) return;
        if (!window.google?.accounts?.id) throw new Error("Google Identity Services did not initialize. Verify the OAuth Web Client ID and authorized JavaScript origin.");

        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: async ({ credential }) => {
            try {
              const response = await fetch("/api/auth", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ action: "google-login", credential })
              });
              const data = await response.json().catch(() => ({}));
              if (!response.ok) throw new Error(data.error || "Google sign-in failed.");
              setAuthUser(data.user);
              setAuthStatus("ready");
              setAuthModalOpen(false);
              setAuthError("");
            } catch (error) {
              setAuthError(getAuthErrorMessage(error, "Google sign-in failed. Please try again."));
            }
          }
        });

        const buttonContainer = googleButtonRef.current;
        if (!cancelled && buttonContainer) {
          buttonContainer.replaceChildren();
          window.google.accounts.id.renderButton(buttonContainer, {
            type: "standard",
            theme: "outline",
            size: "large",
            text: "continue_with",
            shape: "rectangular",
            logo_alignment: "left",
            width: 400
          });
        }
      } catch (error) {
        if (!cancelled) setAuthError(getAuthErrorMessage(error, "Google sign-in is unavailable. Please try again."));
      }
    };

    mountGoogleButton();
    return () => {
      cancelled = true;
      if (googleButtonRef.current) googleButtonRef.current.replaceChildren();
    };
  }, [authModalOpen, authMode]);

  useEffect(() => {
    const report = (error, type) => {
      const payload = { type: String(type || "Error").slice(0, 80), message: String(error?.message || error || "Unknown client error").slice(0, 500), stack: String(error?.stack || "").slice(0, 3500), path: window.location.pathname };
      fetch("/api/client-error", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch(() => {});
    };
    const onError = event => report(event.error || event.message, event.error?.name || "Error");
    const onRejection = event => report(event.reason, event.reason?.name || "UnhandledRejection");
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => { window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onRejection); };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("resetToken");
    if (!token) return;
    setAuthResetToken(token); setAuthMode("reset"); setAuthModalOpen(true);
    params.delete("resetToken");
    const query = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (query ? "?" + query : "") + window.location.hash);
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/pro-checkout", { headers: { Accept: "application/json" } }).then((response) => response.json()).then((data) => { if (active && data.enabled) setProCheckoutInfo(data); }).catch(() => {});
    fetch("/api/auth", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Unable to check your session.");
        if (active) {
          setAuthUser(data.authenticated ? data.user : null);
          setAuthStatus("ready");
        }
      })
      .catch((error) => {
        if (active) {
          setAuthError(getAuthErrorMessage(error, "Could not verify your account session. Check your connection and try again."));
          setAuthStatus("unavailable");
        }
      });
    return () => { active = false; };
  }, []);

  async function submitAuth(event) {
    event.preventDefault();
    setAuthError("");
    setAuthNotice("");
    setAuthBusy(true);
    try {
      const response = await fetch("/api/auth", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: authMode === "register" ? "register" : authMode === "forgot" ? "forgot-password" : authMode === "reset" ? "reset-password" : "login",
          ...(authMode === "register" ? { name: authName.trim() } : {}),
          email: authEmail.trim(),
          password: authPassword,
          ...(authMode === "reset" ? { token: authResetToken } : {})
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Unable to sign in. Please try again.");
      if (authMode === "forgot") { setAuthNotice(data.message || "If an account exists for this email, a reset link has been sent."); setAuthPassword(""); return; }
      setAuthUser(data.user);
      setAuthStatus("ready");
      setAuthModalOpen(false);
      setAuthNotice("");
      if (pdfPreviewUrl) { URL.revokeObjectURL(pdfPreviewUrl); setPdfPreviewUrl(""); }
      setAuthPassword("");
      if (pendingAuthPage) {
        setPageHistory((previous) => [...previous, active]);
        setActive(pendingAuthPage);
        setPendingAuthPage("");
      }
      if (authMode === "register") setSettings((previous) => ({ ...previous, profileName: data.user?.name || previous.profileName }));
    } catch (error) {
      setAuthError(getAuthErrorMessage(error, "Sign-in failed. Please check your details and try again."));
    } finally {
      setAuthBusy(false);
    }
  }


  async function startProCheckout() {
    setProPaymentMessage("");
    if (!authUser) {
      setPendingAuthPage("Pro");
      setAuthMode("login");
      setAuthError("");
      setAuthModalOpen(true);
      return;
    }
    if (isProActive || proPaymentBusy) return;
    setProPaymentBusy(true);
    try {
      const orderResponse = await fetch("/api/pro-checkout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({})
      });
      const order = await orderResponse.json().catch(() => ({}));
      if (!orderResponse.ok) throw new Error(order.error || "Could not start Pro checkout.");

      if (!window.Razorpay) {
        await new Promise((resolve, reject) => {
          const existing = document.querySelector("[data-razorpay-checkout]");
          if (existing) {
            existing.addEventListener("load", resolve, { once: true });
            existing.addEventListener("error", reject, { once: true });
            return;
          }
          const script = document.createElement("script");
          script.src = "https://checkout.razorpay.com/v1/checkout.js";
          script.async = true;
          script.dataset.razorpayCheckout = "true";
          script.onload = resolve;
          script.onerror = () => reject(new Error("Unable to load secure Razorpay checkout."));
          document.body.appendChild(script);
        });
      }
      if (!window.Razorpay) throw new Error("Razorpay checkout is unavailable. Please try again.");

      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: order.name,
        description: order.description,
        order_id: order.orderId,
        prefill: order.prefill,
        theme: { color: "#7657e8" },
        handler: async (payment) => {
          try {
            const verifyResponse = await fetch("/api/pro-verify", {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify(payment)
            });
            const verified = await verifyResponse.json().catch(() => ({}));
            if (!verifyResponse.ok || !verified.activated) throw new Error(verified.error || "Payment verification is pending.");
            const sessionResponse = await fetch("/api/auth", { credentials: "same-origin", headers: { Accept: "application/json" } });
            const session = await sessionResponse.json().catch(() => ({}));
            if (sessionResponse.ok && session.authenticated) setAuthUser(session.user);
            setProPaymentMessage("Payment verified. NoteMap AI Pro is now active for 30 days.");
          } catch (error) {
            setProPaymentMessage(error.message + " If your amount was debited, refresh your account shortly; the Razorpay webhook will reconcile the payment.");
          } finally {
            setProPaymentBusy(false);
          }
        },
        modal: { ondismiss: () => setProPaymentBusy(false) }
      });
      checkout.on("payment.failed", (event) => {
        setProPaymentMessage(event && event.error && event.error.description || "Payment was not completed. You have not been upgraded.");
        setProPaymentBusy(false);
      });
      checkout.open();
    } catch (error) {
      setProPaymentMessage(error.message || "Unable to open checkout.");
      setProPaymentBusy(false);
    }
  }

  async function submitRefundRequest(orderId) {
    const reason = window.prompt("Please tell us why you are requesting a refund (at least 5 characters):");
    if (reason === null) return;
    if (reason.trim().length < 5) { setProPaymentMessage("Please provide a short reason (at least 5 characters)."); return; }
    setProPaymentBusy(true); setProPaymentMessage("");
    try {
      const response = await fetch("/api/pro-refund-request", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ orderId, reason: reason.trim() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not submit refund request.");
      setProPaymentMessage(data.message || "Refund request submitted.");
      const history = await fetch("/api/pro-refund-request", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const historyData = await history.json().catch(() => ({}));
      if (history.ok) setProPaymentHistory(historyData.payments || []);
    } catch (error) { setProPaymentMessage(error.message); }
    finally { setProPaymentBusy(false); }
  }

  async function signOut() {
    try {
      await fetch("/api/auth", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" })
      });
    } catch (error) {
      console.error("Sign out request failed:", error);
    }
    setAuthUser(null);
    setActive("Overview");
    setPageHistory([]);
    setPendingAuthPage("");
    setAuthMode("login");
    setAuthPassword("");
    setAuthNotice("You have been signed out.");
  }
  const [url, setUrl] = useState("");
  const [difficulty, setDifficulty] = useState("intermediate");
  const [outputStructure, setOutputStructure] = useState("balanced");
  const [transcript, setTranscript] = useState("");
  const [mode, setMode] = useState(() => {
    try { return JSON.parse(localStorage.getItem("notemap-settings") || "{}").defaultMode || "detailed"; }
    catch { return "detailed"; }
  });

  const [language, setLanguage] = useState(() => {
    try {
      const savedSettings = localStorage.getItem("notemap-settings");

      if (savedSettings) {
        const parsedSettings = JSON.parse(savedSettings);
        return parsedSettings.defaultLanguage || "hinglish";
      }
    } catch (error) {
      console.error("Failed to load default language:", error);
    }

    return "hinglish";
  });

  const [busy, setBusy] = useState(false);
  const [generationStatus, setGenerationStatus] = useState("");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");

  // AI diagram studio
  const [diagramTopic, setDiagramTopic] = useState("");
  const [diagramType, setDiagramType] = useState("flowchart");
  const [diagramDetail, setDiagramDetail] = useState("balanced");
  const [diagramBusy, setDiagramBusy] = useState(false);
  const [diagramError, setDiagramError] = useState("");
  const [diagramStatus, setDiagramStatus] = useState("");
  const [diagramCode, setDiagramCode] = useState("");
  const [diagramCopied, setDiagramCopied] = useState(false);
  const [diagramRepairCount, setDiagramRepairCount] = useState(0);

  // Question paper solver
  const [questionLanguage, setQuestionLanguage] = useState(() => {
    try {
      const saved = localStorage.getItem("notemap-settings");
      const parsed = saved ? JSON.parse(saved) : {};
      return ["english", "hindi", "hinglish"].includes(parsed.defaultLanguage) ? parsed.defaultLanguage : "hinglish";
    } catch {
      return "hinglish";
    }
  });

  const [questionText, setQuestionText] = useState("");
  const [questionSubject, setQuestionSubject] = useState("");
  const [questionMarks, setQuestionMarks] = useState("5");
  const [questionDetectMarks, setQuestionDetectMarks] = useState(true);
  const [questionFileName, setQuestionFileName] = useState("");
  const [questionBusy, setQuestionBusy] = useState(false);
  const [questionStatus, setQuestionStatus] = useState("");
  const [questionProgress, setQuestionProgress] = useState(null);
  const [questionError, setQuestionError] = useState("");
  const [questionAnswers, setQuestionAnswers] = useState("");
  const [questionFeedback, setQuestionFeedback] = useState({});
  const [questionSessionId, setQuestionSessionId] = useState(() => Date.now());
  const questionAnswerSections = useMemo(
    () => splitQuestionAnswerSections(questionAnswers),
    [questionAnswers]
  );
  const [activeQuestionIndex, setActiveQuestionIndex] = useState(0);
  const [editingQuestionIndex, setEditingQuestionIndex] = useState(null);
  const [questionEditDraft, setQuestionEditDraft] = useState("");


  const [active, setActive] = useState("Overview");
  const [pageHistory, setPageHistory] = useState([]);
  const [mobileNav, setMobileNav] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [recentSearches, setRecentSearches] = useState(() => {
    try { return JSON.parse(localStorage.getItem("notemap-recent-searches") || "[]").slice(0, 5); }
    catch { return []; }
  });

  // Keep custom dropdowns mutually exclusive and close them on outside clicks.
  useEffect(() => {
    const manageCustomDropdowns = (event) => {
      const dropdownSelector = ".generator-custom-dropdown, .app-custom-select";
      const clickedDropdown = event.target.closest(dropdownSelector);
      const clickedSummary = event.target.closest(".generator-custom-dropdown > summary, .app-custom-select > summary");

      if (!clickedDropdown) {
        document.querySelectorAll(`${dropdownSelector}[open]`).forEach((dropdown) => {
          dropdown.open = false;
        });
        return;
      }

      if (clickedSummary) {
        document.querySelectorAll(`${dropdownSelector}[open]`).forEach((dropdown) => {
          if (dropdown !== clickedDropdown) dropdown.open = false;
        });
      }
    };

    document.addEventListener("click", manageCustomDropdowns, true);
    return () => document.removeEventListener("click", manageCustomDropdowns, true);
  }, []);

  // Lock the page behind the mobile/tablet drawer while it is open.
  useEffect(() => {
    if (!mobileNav) return;

    const scrollY = window.scrollY;
    const previousBodyStyle = {
      position: document.body.style.position,
      top: document.body.style.top,
      left: document.body.style.left,
      right: document.body.style.right,
      width: document.body.style.width,
      overflow: document.body.style.overflow
    };

    document.body.style.position = "fixed";
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = "0";
    document.body.style.right = "0";
    document.body.style.width = "100%";
    document.body.style.overflow = "hidden";

    return () => {
      Object.assign(document.body.style, previousBodyStyle);
      window.scrollTo(0, scrollY);
    };
  }, [mobileNav]);

  const [sidebarVisible, setSidebarVisible] = useState(() => {
    try {
      return localStorage.getItem("notemap-sidebar-visible") !== "false";
    } catch {
      return true;
    }
  });

  // Close an expanded sidebar whenever the user clicks outside it.
  useEffect(() => {
    if (!mobileNav && !sidebarVisible) return;

    const closeSidebarOnOutsideClick = (event) => {
      const sidebar = document.querySelector(".sidebar");
      const mobileMenu = document.querySelector(".mobile-menu");
      if (sidebar?.contains(event.target) || mobileMenu?.contains(event.target)) return;

      if (window.matchMedia("(max-width: 760px)").matches) {
        if (mobileNav) setMobileNav(false);
      } else if (sidebarVisible) {
        setSidebarVisible(false);
      }
    };

    document.addEventListener("pointerdown", closeSidebarOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeSidebarOnOutsideClick);
  }, [mobileNav, sidebarVisible]);

  const [search, setSearch] = useState("");
  const [noteSort, setNoteSort] = useState("newest");
  const [noteView, setNoteView] = useState(() => {
    try { return JSON.parse(localStorage.getItem("notemap-settings") || "{}").defaultNoteView || "grid"; }
    catch { return "grid"; }
  });
  const [subjectFilter, setSubjectFilter] = useState("All");
  const [selectedNoteIds, setSelectedNoteIds] = useState([]);
  const [previewNote, setPreviewNote] = useState(null);
  const [editingNote, setEditingNote] = useState(null);

  useEffect(() => {
    if (!authUser || active !== "Pro") return;
    let cancelled = false;
    fetch("/api/pro-refund-request", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || "Unable to load payment history."); return data; })
      .then(data => { if (!cancelled) setProPaymentHistory(data.payments || []); })
      .catch(error => { if (!cancelled) console.warn("[PAYMENT HISTORY]", error.message); });
    return () => { cancelled = true; };
  }, [authUser?.id, active]);
  const noteEditorRef = useRef(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);
  const [audioFile, setAudioFile] = useState(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioStatus, setAudioStatus] = useState("");
  const [videoFile, setVideoFile] = useState(null);
  const [visualBusy, setVisualBusy] = useState(false);
  const [visualStatus, setVisualStatus] = useState("");
  const [longMediaBusy, setLongMediaBusy] = useState(false);
  const [longMediaStatus, setLongMediaStatus] = useState("");
  const [longMediaProgress, setLongMediaProgress] = useState(0);
  const [documentFile, setDocumentFile] = useState(null);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [documentStatus, setDocumentStatus] = useState("");

  // Notes management
  const [notes, setNotes] = useState(() => {
    try {
      const storedNotes = localStorage.getItem("notemap-notes");
      if (storedNotes) {
        const parsedNotes = JSON.parse(storedNotes);
        if (Array.isArray(parsedNotes)) {
          // Remove legacy demo cards so the dashboard only reflects user-created notes.
          return parsedNotes.filter((note) => !String(note?.id || "").startsWith("starter-"));
        }
      }
    } catch (error) {
      console.error("Failed to load saved notes:", error);
    }

    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem("notemap-notes", JSON.stringify(notes));
    } catch (error) {
      console.error("Failed to save notes:", error);
    }
  }, [notes]);

  // Collections management
  const [collections, setCollections] = useState(() => {
    try {
      const stored = localStorage.getItem("notemap-collections");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (error) {
      console.error("Failed to load collections:", error);
    }
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem("notemap-collections", JSON.stringify(collections));
    } catch (error) {
      console.error("Failed to save collections:", error);
    }
  }, [collections]);

  const [newCollectionName, setNewCollectionName] = useState("");
  const [newCollectionParentId, setNewCollectionParentId] = useState("root");
  const [selectedCollection, setSelectedCollection] = useState("All");

  // Study planner data is stored locally in this browser.
  const [studyPlans, setStudyPlans] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("notemap-study-plans") || "[]");
      return Array.isArray(stored) ? stored : [];
    } catch { return []; }
  });
  const [plannerTitle, setPlannerTitle] = useState("");
  const [plannerDeadline, setPlannerDeadline] = useState("");
  const [plannerMinutes, setPlannerMinutes] = useState("30");
  const [quizAttempts, setQuizAttempts] = useState(() => { try { const stored = JSON.parse(localStorage.getItem("notemap-quiz-attempts") || "[]"); return Array.isArray(stored) ? stored : []; } catch { return []; } });
  const [quizTopic, setQuizTopic] = useState("");
  const [quizResultTopic, setQuizResultTopic] = useState("");
  const [quizTotal, setQuizTotal] = useState("10");
  const [quizCorrect, setQuizCorrect] = useState("7");
  const [quizMissed, setQuizMissed] = useState("");
  const [generatedQuiz, setGeneratedQuiz] = useState(null);
  const [quizSelections, setQuizSelections] = useState({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  const [quizGenerating, setQuizGenerating] = useState(false);
  const [quizGenerationError, setQuizGenerationError] = useState("");
  const [quizDifficulty, setQuizDifficulty] = useState("intermediate");
  const [dailyStudyGoal, setDailyStudyGoal] = useState(() => {
    try { return Number(localStorage.getItem("notemap-daily-goal")) || 60; } catch { return 60; }
  });

  useEffect(() => {
    try { localStorage.setItem("notemap-study-plans", JSON.stringify(studyPlans)); } catch (error) { console.error("Failed to save study plans:", error); }
  }, [studyPlans]);
  useEffect(() => {
    try { localStorage.setItem("notemap-quiz-attempts", JSON.stringify(quizAttempts)); }
    catch (error) { console.error("Failed to save quiz attempts:", error); }
  }, [quizAttempts]);
  useEffect(() => {
    try { localStorage.setItem("notemap-daily-goal", String(dailyStudyGoal)); } catch (error) { console.error("Failed to save daily goal:", error); }
  }, [dailyStudyGoal]);

  // Notification center (stored locally in this browser).
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [notifications, setNotifications] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("notemap-notifications") || "[]");
      return Array.isArray(stored) ? stored : [];
    } catch { return []; }
  });
  const notificationPanelRef = useRef(null);
  const activityCountsRef = useRef({ notes: notes.length, plans: studyPlans.length, quizzes: quizAttempts.length });

  useEffect(() => {
    try { localStorage.setItem("notemap-notifications", JSON.stringify(notifications)); }
    catch (error) { console.error("Failed to save notifications:", error); }
  }, [notifications]);

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (notificationPanelRef.current && !notificationPanelRef.current.contains(event.target)) {
        setNotificationOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setNotificationOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  useEffect(() => {
    const previous = activityCountsRef.current;
    const additions = [];
    if (notes.length > previous.notes) additions.push({ id: Date.now() + "-note", title: "New note created", message: "Your learning note has been saved to My notes.", type: "note" });
    if (studyPlans.length > previous.plans) additions.push({ id: Date.now() + "-plan", title: "Study plan added", message: "Your new study plan is ready in Study Planner.", type: "plan" });
    if (quizAttempts.length > previous.quizzes) additions.push({ id: Date.now() + "-quiz", title: "Quiz completed", message: "Your latest quiz attempt has been added to your progress.", type: "quiz" });
    activityCountsRef.current = { notes: notes.length, plans: studyPlans.length, quizzes: quizAttempts.length };
    if (additions.length) {
      setNotifications((current) => [...additions.map((item) => ({ ...item, read: false, createdAt: Date.now() })), ...current].slice(0, 30));
    }
  }, [notes.length, studyPlans.length, quizAttempts.length]);

  const unreadNotificationCount = notifications.filter((item) => !item.read).length;

  function markAllNotificationsRead() {
    setNotifications((current) => current.map((item) => ({ ...item, read: true })));
  }

  function markNotificationRead(id) {
    setNotifications((current) => current.map((item) => item.id === id ? { ...item, read: true } : item));
  }

  // Settings
  const [settings, setSettings] = useState(() => {
    try {
      const savedSettings = localStorage.getItem("notemap-settings");

      return savedSettings
        ? {
            theme: "light",
            notifications: true,
            defaultLanguage: "hinglish",
            defaultMode: "detailed",
            defaultNoteView: "grid",
            profileName: "Uditanshu Kumar",
            ...JSON.parse(savedSettings)
          }
        : {
            theme: "light",
            notifications: true,
            defaultLanguage: "hinglish",
            defaultMode: "detailed",
            defaultNoteView: "grid",
            profileName: "Uditanshu Kumar"
          };
    } catch (error) {
      console.error("Failed to load settings:", error);

      return {
        theme: "light",
        notifications: true,
        defaultLanguage: "hinglish",
        defaultMode: "detailed",
        defaultNoteView: "grid",
        profileName: "Uditanshu Kumar"
      };
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("notemap-settings", JSON.stringify(settings));
    } catch (error) {
      console.error("Failed to save settings:", error);
    }
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    if (!authUser?.id) {
      setWorkspaceSyncStatus("idle");
      return () => { cancelled = true; };
    }

    async function migrateWorkspace() {
      setWorkspaceSyncStatus("syncing");
      const owner = localStorage.getItem("notemap-workspace-owner");
      const canMigrateLocal = !owner || owner === String(authUser.id);
      const readArray = (key) => {
        try {
          const value = JSON.parse(localStorage.getItem(key) || "[]");
          return Array.isArray(value) ? value : [];
        } catch { return []; }
      };
      const readObject = (key) => {
        try {
          const value = JSON.parse(localStorage.getItem(key) || "{}");
          return value && typeof value === "object" && !Array.isArray(value) ? value : {};
        } catch { return {}; }
      };

      try {
        const response = await fetch("/api/workspace", {
          method: canMigrateLocal ? "POST" : "GET",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          ...(canMigrateLocal ? {
            body: JSON.stringify({
              action: "migrate",
              workspace: {
                notes: readArray("notemap-notes"),
                collections: readArray("notemap-collections"),
                studyPlans: readArray("notemap-study-plans"),
                quizAttempts: readArray("notemap-quiz-attempts"),
                settings: readObject("notemap-settings"),
                dailyGoal: Number(localStorage.getItem("notemap-daily-goal")) || 60,
                notifications: readArray("notemap-notifications")
              }
            })
          } : {})
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Cloud workspace migration failed.");
        if (cancelled) return;
        const cloud = payload.workspace || {};
        workspaceRevisionRef.current = Number(cloud.revision) || 0;
        setNotes(Array.isArray(cloud.notes) ? cloud.notes : []);
        setCollections(Array.isArray(cloud.collections) ? cloud.collections : []);
        setStudyPlans(Array.isArray(cloud.studyPlans) ? cloud.studyPlans : []);
        setQuizAttempts(Array.isArray(cloud.quizAttempts) ? cloud.quizAttempts : []);
        setSettings((previous) => ({ ...previous, ...(cloud.settings || {}) }));
        setDailyStudyGoal(Number(cloud.dailyGoal) || 60);
        setNotifications(Array.isArray(cloud.notifications) ? cloud.notifications : []);
        localStorage.setItem("notemap-workspace-owner", String(authUser.id));
        setWorkspaceSyncStatus("ready");
      } catch (error) {
        console.error("[WORKSPACE SYNC] Migration failed; keeping browser data:", error);
        if (!cancelled) setWorkspaceSyncStatus("error");
      }
    }

    migrateWorkspace();
    return () => { cancelled = true; };
  }, [authUser?.id, workspaceSyncRetry]);

  useEffect(() => {
    if (!authUser?.id || workspaceSyncStatus !== "ready") return undefined;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/workspace", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            action: "replace",
            baseRevision: workspaceRevisionRef.current,
            workspace: { notes, collections, studyPlans, quizAttempts, settings, dailyGoal: dailyStudyGoal, notifications }
          })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Cloud workspace save failed.");
        workspaceRevisionRef.current = Number(payload.workspace?.revision) || workspaceRevisionRef.current;
      } catch (error) {
        console.error("[WORKSPACE SYNC] Auto-save failed; local data is preserved:", error);
        setWorkspaceSyncStatus("error");
      }
    }, 900);
    return () => clearTimeout(timer);
  }, [authUser?.id, workspaceSyncStatus, notes, collections, studyPlans, quizAttempts, settings, dailyStudyGoal, notifications]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    try {
      localStorage.setItem("notemap-sidebar-visible", String(sidebarVisible));
    } catch (error) {
      console.error("Failed to save sidebar preference:", error);
    }
  }, [sidebarVisible]);

  // Sidebar navigation
  const nav = [
    { label: "Overview", icon: <FiGrid /> },
    { label: "My notes", icon: <FiBookOpen /> },
    { label: "Recent", icon: <FiClock /> },
    { label: "Saved", icon: <FiBookmark /> },
    { label: "Question Solver", icon: <FiFileText /> },
    { label: "AI Diagrams", icon: <FiGitBranch /> },
    { label: "Source Tools", icon: <FiFileText /> },
    { label: "Study Planner", icon: <FiCalendar /> },
    { label: "Learning Hub", icon: <FiTarget /> }
  ];

  // Filter notes according to active page
  const filtered = useMemo(() => {
    let filteredNotes = [...notes];

    if (active === "My notes") {
      filteredNotes.sort((a, b) => b.createdAt - a.createdAt);
    } else if (active === "Recent") {
      filteredNotes.sort((a, b) => b.createdAt - a.createdAt);
    } else if (active === "Saved") {
      filteredNotes = filteredNotes
        .filter((note) => note.saved)
        .sort((a, b) => b.createdAt - a.createdAt);
    } else if (active === "Collections") {
      if (selectedCollection !== "All") {
        filteredNotes = filteredNotes.filter(
          (note) => note.collection === selectedCollection
        );
      }

      filteredNotes.sort((a, b) => b.createdAt - a.createdAt);
    } else {
      filteredNotes.sort((a, b) => b.createdAt - a.createdAt);
      filteredNotes = filteredNotes.slice(0, 3);
    }

    const matchingNotes = filteredNotes.filter((note) => {
      const matchesSearch = `${note.title} ${note.subject} ${note.tag} ${note.collection || ""}`
        .toLowerCase()
        .includes(search.toLowerCase());
      const matchesSubject = subjectFilter === "All" || note.subject === subjectFilter;
      const matchesCollection = selectedCollection === "All" || (note.collection || "Uncategorized") === selectedCollection;
      return matchesSearch && matchesSubject && matchesCollection;
    });

    if (noteSort === "oldest") {
      matchingNotes.sort((a, b) => a.createdAt - b.createdAt);
    } else if (noteSort === "title") {
      matchingNotes.sort((a, b) => a.title.localeCompare(b.title));
    } else {
      matchingNotes.sort((a, b) => b.createdAt - a.createdAt);
    }

    return matchingNotes;
  }, [notes, search, active, selectedCollection, noteSort, subjectFilter]);

  // Dashboard activity is based on notes actually created in the last seven days.
  const weeklyActivity = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(today);
      day.setDate(today.getDate() - 6 + index);
      const nextDay = new Date(day);
      nextDay.setDate(day.getDate() + 1);
      const count = notes.filter((note) => {
        const createdAt = Number(note.createdAt);
        const hasRealContent = String(note.content || "").trim().length > 0;
        return hasRealContent && !String(note.id || "").startsWith("starter-")
          && Number.isFinite(createdAt) && createdAt >= day.getTime() && createdAt < nextDay.getTime();
      }).length;
      return {
        label: day.toLocaleDateString("en-US", { weekday: "short" }),
        date: day.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        count
      };
    });
  }, [notes]);

  const weeklyNoteCount = weeklyActivity.reduce((total, day) => total + day.count, 0);
  const activeStudyDays = weeklyActivity.filter((day) => day.count > 0).length;
  const recentDashboardNotes = useMemo(
    () => notes
      .filter((note) => String(note.content || "").trim() && !String(note.id || "").startsWith("starter-"))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, 3),
    [notes]
  );
  const continueNote = recentDashboardNotes[0] || null;
  const previewHeadings = useMemo(() => {
    if (!previewNote?.content) return [];
    return previewNote.content.split("\n").flatMap((line) => {
      const match = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line.trim());
      return match ? [{ level: match[1].length, title: match[2].replace(/\*\*/g, "").replace(/\*/g, "").trim() }] : [];
    }).map((heading, index) => ({ ...heading, id: `note-heading-${index}` }));
  }, [previewNote?.content]);
  const noteQuality = useMemo(() => {
    const content = String(result || "").trim();
    if (!content) return null;
    const words = content.split(/\s+/).filter(Boolean).length;
    const headings = (content.match(/^#{1,3}\s+.+$/gm) || []).length;
    const paragraphs = content.split(/\n\s*\n/).map((part) => part.trim().toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ")).filter((part) => part.length > 45);
    const seen = new Set();
    let duplicates = 0;
    paragraphs.forEach((paragraph) => {
      if (seen.has(paragraph)) duplicates += 1;
      else seen.add(paragraph);
    });
    const hasStructure = /(^[-*+]\s|^\d+[.)]\s|^\|.+\|)/m.test(content);
    const checks = [
      { label: "Useful content length", detail: words >= 120 ? `${words.toLocaleString()} words` : `Only ${words} words`, passed: words >= 120 },
      { label: "Section organization", detail: headings >= 2 ? `${headings} headings` : `${headings} headings found`, passed: headings >= 2 },
      { label: "Readable structure", detail: hasStructure ? "Lists or tables detected" : "No lists or tables detected", passed: hasStructure },
      { label: "Repeated paragraphs", detail: duplicates === 0 ? "No obvious repeats" : `${duplicates} repeated block(s)`, passed: duplicates === 0 }
    ];
    return { words, headings, score: Math.round(checks.filter((check) => check.passed).length / checks.length * 100), checks };
  }, [result]);
  const chartMax = Math.max(1, ...weeklyActivity.map((day) => day.count));
  const chartPoints = weeklyActivity
    .map((day, index) => `${35 + index * 105},${106 - (day.count / chartMax) * 76}`)
    .join(" ");

  // Navigation helper
  function navigateBack() {
    setPageHistory((previous) => {
      if (!previous.length) return previous;
      const next = [...previous];
      const previousPage = next.pop();
      setActive(previousPage);
      setMobileNav(false);
      return next;
    });
  }

  function navigateTo(page) {
    // Guest access is intentionally limited to the Overview dashboard.
    // All other workspace pages require a signed-in account.
    if (!authUser && page !== "Overview") {
      setPendingAuthPage(page);
      setAuthMode("login");
      setAuthError("");
      setAuthNotice("Sign in or create a free account to access this workspace feature.");
      setAuthModalOpen(true);
      setMobileNav(false);
      return;
    }

    if (page !== active) setPageHistory((previous) => [...previous, active]);
    setActive(page);
    setMobileNav(false);

    if (page === "Collections") {
      setSelectedCollection("All");
    }
  }

  useEffect(() => {
    function handleGlobalShortcut(event) {
      const target = event.target;
      const isTyping = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
        setCommandQuery("");
      } else if (event.key === "Escape") {
        setCommandOpen(false);
      } else if (event.key === "/" && !isTyping && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setCommandOpen(true);
        setCommandQuery("");
      }
    }
    window.addEventListener("keydown", handleGlobalShortcut);
    return () => window.removeEventListener("keydown", handleGlobalShortcut);
  }, []);

  function openCommandNote(note, query = "") {
    const normalizedQuery = query.trim();
    if (normalizedQuery) {
      setRecentSearches((previous) => {
        const next = [normalizedQuery, ...previous.filter((item) => item.toLowerCase() !== normalizedQuery.toLowerCase())].slice(0, 5);
        try { localStorage.setItem("notemap-recent-searches", JSON.stringify(next)); } catch {}
        return next;
      });
    }
    setCommandOpen(false);
    setCommandQuery("");
    navigateTo("My notes");
    setSearch("");
    setPreviewNote(note);
  }

  async function transcribeAudio() {
    if (!audioFile || audioBusy || busy) return;
    setAudioBusy(true);
    setAudioStatus("Uploading audio for transcription...");
    setError("");
    try {
      if (audioFile.size > 2_800_000) {
        throw new Error("Audio file must be 2.8 MB or smaller. Compress it or split it into shorter parts.");
      }
      const bytes = new Uint8Array(await audioFile.arrayBuffer());
      let binary = "";
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
      }
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64: btoa(binary),
          fileName: audioFile.name,
          mimeType: audioFile.type || "audio/mpeg"
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Audio transcription failed.");
      setTranscript((previous) => mergeTranscriptSources([
        { source: "Existing transcript and visual content", text: previous },
        { source: "Audio transcription", text: data.transcript || "" }
      ]));
      setShowTranscript(true);
      setAudioStatus("Audio transcribed successfully and merged with existing sources. Generate notes when ready.");
    } catch (error) {
      setError(error.message || "Could not transcribe this audio file.");
      setAudioStatus("");
    } finally {
      setAudioBusy(false);
    }
  }

  async function analyzeVideoFrames() {
    if (!videoFile || visualBusy || busy) return;
    setVisualBusy(true);
    setVisualStatus("Preparing video frames...");
    setError("");
    const objectUrl = URL.createObjectURL(videoFile);
    try {
      const video = document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      video.src = objectUrl;
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = resolve;
        video.onerror = () => reject(new Error("This video format could not be opened in your browser."));
      });
      if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("Could not read the video duration.");
      const timestamps = [...new Set([Math.min(0.1, video.duration / 2), video.duration * 0.2, video.duration * 0.4, video.duration * 0.6, video.duration * 0.8, Math.max(0.05, video.duration - 0.25)])];
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Your browser could not prepare video frames.");
      const frames = [];
      for (let index = 0; index < timestamps.length; index += 1) {
        setVisualStatus(`Extracting frame ${index + 1} of ${timestamps.length}...`);
        await new Promise((resolve, reject) => {
          video.onseeked = resolve;
          video.onerror = () => reject(new Error("Could not read a frame from this video."));
          video.currentTime = timestamps[index];
        });
        const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        frames.push(canvas.toDataURL("image/jpeg", 0.62));
      }
      setVisualStatus("Analyzing slides, diagrams and on-screen text...");
      const response = await fetch("/api/analyze-frames", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frames })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Video frame analysis failed.");
      const visualTranscript = data.text || "";
      setTranscript((previous) => mergeTranscriptSources([
        { source: "Existing transcript and audio content", text: previous },
        { source: "Video visual analysis (" + (data.provider || "Vision AI") + ")", text: visualTranscript }
      ]));
      setShowTranscript(true);
      setVisualStatus("Visual content extracted and merged with existing sources. Generate notes when ready.");
    } catch (error) {
      setError(error.message || "Could not analyze this video.");
      setVisualStatus("");
    } finally {
      URL.revokeObjectURL(objectUrl);
      setVisualBusy(false);
    }
  }


  async function processLongMedia(file, kind) {
    if (!file || longMediaBusy || busy) return;
    setLongMediaBusy(true);
    setLongMediaProgress(0);
    setLongMediaStatus("Connecting to your local NoteMap worker...");
    setError("");
    try {
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      const allowed = kind === "audio"
        ? ["mp3", "m4a", "wav", "ogg", "webm", "mp4", "aac"]
        : ["mp4", "webm", "mov", "mkv"];
      if (!allowed.includes(extension)) throw new Error("Unsupported file format. Choose " + allowed.join(", ").toUpperCase() + ".");
      if (kind === "audio" && file.size > 30 * 1024 * 1024) throw new Error("Audio upload limit is 30 MB.");
      if (kind === "video" && file.size > 2 * 1024 * 1024 * 1024) throw new Error("Video upload limit is 2 GB.");

      const health = await fetch("http://127.0.0.1:8765/health");
      if (!health.ok) throw new Error("Local worker is not ready. Start local-media-worker/start-windows.bat and retry.");
      const form = new FormData();
      form.append("file", file, file.name);
      setLongMediaStatus("Uploading file to your own computer's local worker. No cloud storage is used...");
      const createResponse = await fetch("http://127.0.0.1:8765/jobs?kind=" + kind, { method: "POST", body: form });
      const created = await createResponse.json().catch(() => ({}));
      if (!createResponse.ok) throw new Error(created.detail || "Could not send media to the local worker.");
      setLongMediaStatus(kind === "video"
        ? "Processing locally: audio transcription + OCR on every second (up to 5 hours)..."
        : "Transcribing locally with the downloaded Whisper model...");
      let completed = false;
      for (let attempt = 0; attempt < 17280; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const statusResponse = await fetch("http://127.0.0.1:8765/jobs/" + created.jobId);
        const statusData = await statusResponse.json().catch(() => ({}));
        if (!statusResponse.ok) throw new Error(statusData.detail || "Could not retrieve local processing status.");
        setLongMediaProgress(Number(statusData.progressPercent || 0));
        if (statusData.status === "failed") throw new Error(statusData.error || "Local media processing failed.");
        if (statusData.status === "completed") {
          setLongMediaStatus("Loading extracted transcript and OCR text...");
          const resultResponse = await fetch("http://127.0.0.1:8765/jobs/" + created.jobId + "/result");
          if (!resultResponse.ok) throw new Error("Could not load the local processing result.");
          const extractedText = await resultResponse.text();
          if (!extractedText.trim()) throw new Error("No readable speech or on-screen text was found.");
          setTranscript((previous) => mergeTranscriptSources([
            { source: "Existing transcript and extracted content", text: previous },
            { source: kind === "video" ? "Local video audio + 1-FPS frame OCR" : "Local Whisper audio transcription", text: extractedText }
          ]));
          setShowTranscript(true);
          setLongMediaProgress(100);
          setLongMediaStatus("Completed locally. Extracted content has been merged with your transcript. Generate notes when ready.");
          completed = true;
          break;
        }
        setLongMediaStatus(
          (statusData.stage || "Processing") + " · " + Math.round(Number(statusData.progressPercent || 0)) + "% · " +
          Number(statusData.framesProcessed || 0).toLocaleString() + "/" + Number(statusData.totalFrames || 0).toLocaleString() + " frames"
        );
      }
      if (!completed) throw new Error("Processing is still running on your PC. Keep the worker window open and retry checking the job.");
    } catch (error) {
      setError(error.message || "Local media processing failed.");
      setLongMediaStatus("");
    } finally {
      setLongMediaBusy(false);
    }
  }

  async function extractStudyDocument() {
    if (!documentFile || documentBusy || busy) return;
    const isPdf = documentFile.type === "application/pdf" || /\.pdf$/i.test(documentFile.name);
    const isPptx = /\.pptx$/i.test(documentFile.name) || documentFile.type === "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    if (!isPdf && !isPptx) { setError("Please upload a PDF or PowerPoint (.pptx) file."); return; }
    if (documentFile.size > 20 * 1024 * 1024) { setError("PDF/PPTX files must be 20 MB or smaller."); return; }
    setDocumentBusy(true); setError(""); setDocumentStatus("Reading document...");
    try {
      let extractedText = "";
      let visualFrames = [];
      if (isPdf) {
        const pdfjs = await import(/* @vite-ignore */ "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.mjs";
        const pdf = await pdfjs.getDocument({ data: await documentFile.arrayBuffer() }).promise;
        if (pdf.numPages > 80) throw new Error("PDF has more than 80 pages. Split it into smaller files.");
        const pages = [];
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          setDocumentStatus("Extracting PDF page " + pageNumber + " of " + pdf.numPages + "...");
          const page = await pdf.getPage(pageNumber);
          const content = await page.getTextContent();
          const pageText = content.items.map((item) => typeof item.str === "string" ? item.str : "").filter(Boolean).join(" ").trim();
          if (pageText) pages.push("--- PDF page " + pageNumber + " ---\n" + pageText);
          if (!pageText && visualFrames.length < 6) {
            const baseViewport = page.getViewport({ scale: 1 });
            const scale = Math.min(1, 960 / Math.max(baseViewport.width, baseViewport.height));
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(viewport.width));
            canvas.height = Math.max(1, Math.round(viewport.height));
            const context = canvas.getContext("2d");
            if (context) {
              await page.render({ canvasContext: context, viewport }).promise;
              visualFrames.push(canvas.toDataURL("image/jpeg", 0.5));
            }
          }
        }
        extractedText = pages.join("\n\n").trim();
      } else {
        const JSZip = (await import(/* @vite-ignore */ "https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm")).default;
        const archive = await JSZip.loadAsync(await documentFile.arrayBuffer());
        const slidePaths = Object.keys(archive.files).filter((path) => /^ppt\/slides\/slide\d+\.xml$/i.test(path))
          .sort((a, b) => Number(a.match(/slide(\d+)/i)?.[1]) - Number(b.match(/slide(\d+)/i)?.[1]));
        if (!slidePaths.length) throw new Error("No readable slides were found in this PowerPoint file.");
        if (slidePaths.length > 100) throw new Error("PowerPoint has more than 100 slides. Split it into smaller files.");
        const slides = [];
        for (let index = 0; index < slidePaths.length; index += 1) {
          setDocumentStatus("Extracting PowerPoint slide " + (index + 1) + " of " + slidePaths.length + "...");
          const xml = await archive.file(slidePaths[index]).async("string");
          const parsed = new DOMParser().parseFromString(xml, "application/xml");
          const textRuns = Array.from(parsed.getElementsByTagName("a:t")).map((node) => node.textContent || "").filter(Boolean);
          if (textRuns.length) slides.push("--- Slide " + (index + 1) + " ---\n" + textRuns.join(" "));
        }
        extractedText = slides.join("\n\n").trim();
      }
      if (visualFrames.length) {
        setDocumentStatus("Running OCR on scanned PDF pages...");
        const response = await fetch("/api/analyze-frames", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ frames: visualFrames }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Scanned PDF OCR failed.");
        extractedText = [extractedText, "--- OCR from scanned PDF pages ---\n" + data.text].filter(Boolean).join("\n\n");
      }
      if (!extractedText) throw new Error("No readable text was found in this document.");
      if (extractedText.length > 80000) extractedText = extractedText.slice(0, 80000);
      setTranscript((previous) => mergeTranscriptSources([
        { source: "Existing video/audio sources", text: previous },
        { source: (isPdf ? "PDF document: " : "PowerPoint: ") + documentFile.name, text: extractedText }
      ]));
      setShowTranscript(true);
      setDocumentStatus("Document content extracted and merged. Generate notes when ready.");
    } catch (error) {
      console.error("Study document extraction failed:", error);
      setError(error.message || "Could not extract this document.");
      setDocumentStatus("");
    } finally { setDocumentBusy(false); }
  }


  // Cloud fallback: hosted captions -> isolated, account-owned cloud media job.
  async function extractYouTubeWithLocalWorker(videoUrl) {
    setLongMediaBusy(true);
    setLongMediaProgress(0);
    setLongMediaStatus("Queuing private cloud transcription...");
    try {
      const createResponse = await fetch("/api/media-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: videoUrl })
      });
      const created = await createResponse.json().catch(() => ({}));
      if (!createResponse.ok) throw new Error(created.error || "Could not start cloud YouTube transcription.");
      if (!created.jobId) throw new Error("Cloud worker did not return a valid job ID.");

      setLongMediaStatus("Cloud job queued. Your laptop is not doing the transcription...");
      for (let attempt = 0; attempt < 3600; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, Number(created.pollAfterMs) || 3000));
        const statusResponse = await fetch("/api/media-jobs?jobId=" + encodeURIComponent(created.jobId), {
          cache: "no-store"
        });
        const statusData = await statusResponse.json().catch(() => ({}));
        if (!statusResponse.ok) throw new Error(statusData.error || "Could not retrieve cloud job status.");
        setLongMediaProgress(Number(statusData.progressPercent || 0));
        if (statusData.status === "failed") throw new Error(statusData.error || "Cloud transcription failed.");
        if (statusData.status === "completed") {
          const extractedText = String(statusData.transcript || "").trim();
          if (extractedText.length < 80) throw new Error("The cloud worker did not produce a usable transcript.");
          setLongMediaProgress(100);
          setLongMediaStatus("");
          return extractedText;
        }
        setLongMediaStatus((statusData.stage || "Processing on cloud worker") + " · " +
          Math.round(Number(statusData.progressPercent || 0)) + "%");
      }
      throw new Error("Cloud transcription is taking longer than expected. Your job remains queued or processing; retry checking it shortly.");
    } finally {
      setLongMediaBusy(false);
    }
  }

  // AI Notes Generation
  async function generate() {
    if (busy) return;

    setError("");
    setResult("");
    setGenerationStatus("");

    if (!url.trim() && !transcript.trim()) {
      setError("Paste a public video link or add a transcript to continue.");
      return;
    }

    if (url.trim()) {
      try {
        const parsed = new URL(url.trim());
        if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) throw new Error();
      } catch {
        setError("Please enter a valid public HTTPS video link.");
        return;
      }
    }

    const controller = new AbortController();

    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 120000);

    setBusy(true);

    // Keep the generation area free of technical status text.

    try {
      let extractedForRequest = transcript.trim();
      const isYouTubeUrl = /^https:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(url.trim());
      if (url.trim() && !isYouTubeUrl && !extractedForRequest) {
        setGenerationStatus("Preparing video transcription...");
        extractedForRequest = await extractYouTubeWithLocalWorker(url.trim());
        setTranscript(extractedForRequest);
        setGenerationStatus("Transcript ready. Generating your notes...");
      }
      let response = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        signal: controller.signal,
        body: JSON.stringify({
          url: url.trim(),
          transcript: extractedForRequest,
          difficulty,
          outputStructure,
          mode,
          language
        })
      });

      let responseText = await response.text();

      let data;

      try {
        data = responseText ? JSON.parse(responseText) : null;
      } catch (parseError) {
        console.error("Invalid API response:", {
          status: response.status,
          statusText: response.statusText,
          response: responseText
        });

        throw new Error(
          response.status === 404
            ? "Notes API route was not found (404). Run npx vercel dev so the /api routes are available, then try again."
            : response.status === 429
            ? "The AI service is temporarily rate-limited. Please wait a little and try again."
            : `Server returned an invalid response (HTTP ${response.status}). Check terminal logs.`
        );
      }


      if (response.status === 422 && data?.code === "CAPTIONS_UNAVAILABLE" && url.trim() && !transcript.trim()) {
        // Local Whisper may take longer than the hosted API request timeout.
        clearTimeout(timeoutId);
        setGenerationStatus("");
        const extractedTranscript = await extractYouTubeWithLocalWorker(url.trim());
        setTranscript(extractedTranscript);
        setGenerationStatus("");
        response = await fetch("/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            url: url.trim(),
            transcript: extractedTranscript,
            difficulty,
            outputStructure,
            mode,
            language
          })
        });
        responseText = await response.text();
        try {
          data = responseText ? JSON.parse(responseText) : null;
        } catch {
          throw new Error("The notes service returned an invalid response after transcription.");
        }
      }

      if (!response.ok) {
        throw new Error(
          data?.error ||
            `Could not generate notes. Server returned HTTP ${response.status}.`
        );
      }

      if (!data || !data.notes) {
        throw new Error(
          "Server returned an empty response. Check backend terminal logs."
        );
      }

      setResult(data.notes);

      const newNote = {
        id: `note-${Date.now()}`,
        title: url.trim()
          ? `Notes: ${
              url.trim().split("v=")[1]?.split("&")[0] ||
              "YouTube Lecture"
            }`
          : "My Generated Study Notes",
        subject: "Video Notes",
        date: "Just now",
        tag:
          mode === "interview"
            ? "Interview prep"
            : mode === "revision"
            ? "Quick revision"
            : "Concept notes",
        color: "violet",
        content: data.notes,
        saved: false,
        collection: "Uncategorized",
        createdAt: Date.now()
      };

      setNotes((previous) => [newNote, ...previous]);
      setGenerationStatus("Your notes are ready!");
    } catch (error) {
      let message;
      if (error.name === "AbortError") {
        message = "Generation is taking longer than expected. Please try a shorter video.";
      } else {
        message = error.message || "Something went wrong.";
      }

      // Keep existing manual recovery paths when local automatic extraction is unavailable.
      if (/caption|transcript|local NoteMap worker|yt-dlp/i.test(message)) {
        setShowTranscript(true);
        setError(message + " You can also use the existing audio/video upload or paste a transcript manually.");
      } else {
        setError(message);
      }
    } finally {
      clearTimeout(timeoutId);
      setBusy(false);
    }
  }

  // Generate an editable Mermaid diagram through the configured multi-provider AI fallback.
  async function generateDiagram() {
    if (diagramBusy) return;
    const topic = diagramTopic.trim();
    if (topic.length < 8) {
      setDiagramError("Please describe the concept or process in at least 8 characters.");
      return;
    }

    setDiagramBusy(true);
    setDiagramError("");
    setDiagramStatus("Creating your diagram...");
    setDiagramCode("");
    setDiagramCopied(false);
    setDiagramRepairCount(0);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 90000);

    try {
      const response = await fetch("/api/generate-diagram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          topic,
          diagramType,
          detail: diagramDetail,
          language
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = response.status === 404
          ? "Diagram API route was not found. Run npx vercel dev to use the /api routes locally."
          : data?.error || `Could not generate the diagram (HTTP ${response.status}).`;
        throw new Error(message);
      }
      if (!data.diagram) throw new Error("The AI provider returned an empty diagram.");
      setDiagramCode(data.diagram);
      setDiagramStatus("Diagram generated successfully.");
    } catch (error) {
      setDiagramError(error.name === "AbortError" ? "Diagram generation timed out. Please try again." : error.message || "Could not generate the diagram.");
      setDiagramStatus("");
    } finally {
      clearTimeout(timeoutId);
      setDiagramBusy(false);
    }
  }

  async function repairDiagram(source, reason) {
    if (diagramBusy || diagramRepairCount >= 2) return;
    setDiagramRepairCount((count) => count + 1);
    setDiagramBusy(true);
    setDiagramError("");
    setDiagramStatus("Correcting Mermaid syntax automatically...");
    try {
      const response = await fetch("/api/generate-diagram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: diagramTopic.trim(),
          diagramType,
          detail: diagramDetail,
          language,
          repair: true,
          diagram: source,
          repairReason: reason
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.diagram) throw new Error(data.error || "Automatic diagram correction failed.");
      setDiagramCode(data.diagram);
      setDiagramStatus("Invalid hierarchy or syntax was corrected automatically.");
    } catch (error) {
      setDiagramError(error.message || "Could not correct the Mermaid diagram. Please regenerate it.");
      setDiagramStatus("");
    } finally {
      setDiagramBusy(false);
    }
  }

  async function copyDiagramCode() {
    if (!diagramCode) return;
    try {
      await navigator.clipboard.writeText(diagramCode);
      setDiagramCopied(true);
      setTimeout(() => setDiagramCopied(false), 1800);
    } catch {
      setDiagramError("Clipboard access was blocked. Select and copy the Mermaid source manually.");
    }
  }

  function downloadDiagramSvg() {
    const svg = document.querySelector("#diagram-studio-preview .mermaid-diagram svg");
    if (!svg) {
      setDiagramError("The diagram preview is not ready yet. Wait for it to render, then try again.");
      return;
    }
    const clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const source = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = (diagramTopic.trim().slice(0, 48).replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "notemap-diagram") + ".svg";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  // Question Solver: load text files or extract selectable text from a PDF
  async function handleQuestionFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const allowedTextFile = /\.(txt|md|csv)$/i.test(file.name);

    if (!isPdf && !allowedTextFile) {
      setQuestionError("Please upload a PDF, .txt, .md or .csv file.");
      event.target.value = "";
      return;
    }

    const maxSize = isPdf ? 10 * 1024 * 1024 : 2 * 1024 * 1024;
    if (file.size > maxSize) {
      setQuestionError(isPdf ? "PDF size must be 10 MB or less." : "Text file size must be 2 MB or less.");
      event.target.value = "";
      return;
    }

    setQuestionError("");
    setQuestionStatus(isPdf ? "Reading PDF pages..." : "Reading question file...");

    try {
      let extractedText = "";

      if (isPdf) {
        // Load PDF.js from jsDelivr so no server-side upload or PDF package is required.
        const pdfjs = await import(/* @vite-ignore */ "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc =
          "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.mjs";

        const pdfData = await file.arrayBuffer();
        const pdf = await pdfjs.getDocument({ data: pdfData }).promise;

        if (pdf.numPages > 50) {
          throw new Error("This PDF has more than 50 pages. Please split it into smaller files.");
        }

        const pageTexts = [];
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          setQuestionStatus(`Extracting text from PDF page ${pageNumber} of ${pdf.numPages}...`);
          const page = await pdf.getPage(pageNumber);
          const content = await page.getTextContent();
          // Rebuild visual lines from PDF.js coordinates so numbered questions
          // remain separate instead of being flattened into one long paragraph.
          const textItems = content.items
            .filter((item) => typeof item.str === "string" && item.str.trim())
            .map((item) => ({ text: item.str.trim(), x: Number(item.transform?.[4] || 0), y: Number(item.transform?.[5] || 0) }))
            .sort((left, right) => Math.abs(right.y - left.y) > 2.5 ? right.y - left.y : left.x - right.x);
          const visualLines = [];
          for (const item of textItems) {
            let line = visualLines.find((entry) => Math.abs(entry.y - item.y) <= 2.5);
            if (!line) {
              line = { y: item.y, items: [] };
              visualLines.push(line);
            }
            line.items.push(item);
          }
          const pageText = visualLines
            .sort((left, right) => right.y - left.y)
            .map((line) => line.items.sort((left, right) => left.x - right.x).map((item) => item.text).join(" "))
            .join("\n");
          pageTexts.push(`--- Page ${pageNumber} ---\n${pageText}`);
        }

        extractedText = pageTexts.join("\n\n").trim();
        if (!extractedText) {
          throw new Error("No selectable text was found. This may be a scanned/image-only PDF; OCR is not supported yet.");
        }
      } else {
        extractedText = (await file.text()).trim();
        if (!extractedText) {
          throw new Error("The selected file is empty.");
        }
      }

      setQuestionText(extractedText);
      setQuestionFileName(file.name);
      setQuestionAnswers("");
      setQuestionStatus("File text extracted. Review the questions and generate answers.");
    } catch (error) {
      console.error("Question file extraction failed:", error);
      setQuestionError(error.message || "Could not read this file. Please try another file.");
      setQuestionStatus("");
    }
  }

  // Generate answers for all supplied questions
  async function generateAnswers() {
    if (questionBusy) return;

    const questions = questionText.trim();
    if (questions.length < 10) {
      setQuestionError("Please paste or upload a complete question list.");
      return;
    }

    setQuestionBusy(true);
    setQuestionProgress(null);
    setQuestionError("");
    setQuestionStatus("Preparing your questions...");
    setQuestionAnswers("");
    setQuestionFeedback({});
    setQuestionSessionId(Date.now());
    setActiveQuestionIndex(0);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 300000);

    try {
      setQuestionStatus("Generating answers for all questions...");
      const response = await fetch("/api/answer-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          questions,
          marksPerAnswer: Number(questionMarks),
          detectQuestionMarks: questionDetectMarks,
          language: questionLanguage,
          subject: questionSubject.trim()
        })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const message = response.status === 404
          ? "Question Solver API route was not found (404). Run npx vercel dev so the /api routes are available, then try again."
          : response.status === 429
          ? "The AI service is temporarily rate-limited. Please wait a little and try again."
          : errorData?.error || `Could not generate answers (HTTP ${response.status}).`;
        throw new Error(message);
      }
      if (!response.body) {
        throw new Error("This browser does not support streamed generation progress.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalData = null;
      const processSseEvent = (rawEvent) => {
        const normalized = rawEvent.replace(/\r/g, "");
        const lines = normalized.split("\n");
        const eventName = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!eventName || !data) return;
        let payload;
        try { payload = JSON.parse(data); } catch { return; }
        if (eventName === "start") {
          setQuestionProgress({ current: 0, total: payload.totalBatches, status: "processing" });
        } else if (eventName === "progress") {
          setQuestionProgress({ current: payload.currentBatch, total: payload.totalBatches, status: payload.status });
        } else if (eventName === "complete") {
          finalData = payload;
        } else if (eventName === "failure") {
          throw new Error(payload.error || "A question batch failed.");
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.replace(/\r\n/g, "\n").split("\n\n");
        buffer = events.pop() || "";
        for (const rawEvent of events) processSseEvent(rawEvent);
      }

      buffer += decoder.decode();
      if (buffer.trim()) processSseEvent(buffer);
      if (!finalData?.answers) {
        throw new Error("The answer stream closed before the completed result arrived. Please retry; if this repeats, split the question paper into smaller parts.");
      }
      setQuestionAnswers(finalData.answers);
      setQuestionStatus("");
      setQuestionProgress(null);
    } catch (error) {
      setQuestionProgress(null);
      setQuestionError(
        error.name === "AbortError"
          ? "Generation timed out. Try fewer questions or split the paper into smaller parts."
          : error.message || "Could not generate answers. Please try again."
      );
      setQuestionStatus("");
    } finally {
      clearTimeout(timeoutId);
      setQuestionBusy(false);
      setQuestionProgress(null);
    }
  }

  async function generatePracticeQuiz(event) {
    event?.preventDefault();
    const topic = quizTopic.trim();
    if (topic.length < 2 || quizGenerating) return;
    setQuizGenerating(true);
    setQuizGenerationError("");
    setGeneratedQuiz(null);
    setQuizSelections({});
    setQuizSubmitted(false);
    try {
      const response = await fetch("/api/generate-quiz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic, count: 5, difficulty: quizDifficulty, language })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not generate the practice quiz.");
      if (!Array.isArray(data.questions) || data.questions.length !== 5) throw new Error("The quiz response was incomplete. Please try again.");
      setGeneratedQuiz({ ...data, id: "ai-quiz-" + Date.now() });
    } catch (error) {
      setQuizGenerationError(error.message || "Could not generate the practice quiz.");
    } finally {
      setQuizGenerating(false);
    }
  }

  function submitGeneratedQuiz(event) {
    event?.preventDefault();
    if (!generatedQuiz || quizSubmitted) return;
    const grade = gradeQuiz(generatedQuiz.questions, quizSelections);
    if (!grade.total) return;
    setQuizSubmitted(true);
    setQuizAttempts((previous) => [{
      id: generatedQuiz.id,
      source: "ai-quiz",
      topic: generatedQuiz.topic,
      total: grade.total,
      correct: grade.correct,
      missedQuestions: grade.missedQuestions,
      createdAt: Date.now()
    }, ...previous.filter((attempt) => attempt.id !== generatedQuiz.id)]);
  }

  function resetGeneratedQuiz() {
    setGeneratedQuiz(null);
    setQuizSelections({});
    setQuizSubmitted(false);
    setQuizGenerationError("");
  }

  function recordQuestionFeedback(index, understood) {
    const section = questionAnswerSections[index];
    if (!section) return;
    const attemptId = `question-feedback-${questionSessionId}-${index}`;
    const topic = questionSubject.trim() || "Question Solver";
    const missedQuestions = understood ? [] : [section.label || `Question ${index + 1}`];
    setQuestionFeedback((previous) => ({ ...previous, [index]: understood ? "understood" : "practice" }));
    setQuizAttempts((previous) => [{
      id: attemptId, source: "question-solver", topic, total: 1,
      correct: understood ? 1 : 0, missedQuestions, createdAt: Date.now()
    }, ...previous.filter((attempt) => attempt.id !== attemptId)]);
  }

  async function copyQuestionSection(content) {
    try {
      await navigator.clipboard.writeText(content);
      setQuestionStatus("Question answer copied.");
      window.setTimeout(() => setQuestionStatus((current) => current === "Question answer copied." ? "" : current), 1800);
    } catch (error) {
      const textArea = document.createElement("textarea");
      textArea.value = content;
      textArea.style.position = "fixed";
      textArea.style.opacity = "0";
      document.body.appendChild(textArea);
      textArea.select();
      const copied = document.execCommand("copy");
      textArea.remove();
      setQuestionStatus(copied ? "Question answer copied." : "Could not copy this answer.");
      window.setTimeout(() => setQuestionStatus(""), 1800);
    }
  }

  function saveQuestionSectionEdit(index) {
    const updatedSections = questionAnswerSections.map((section, sectionIndex) =>
      sectionIndex === index ? { ...section, content: questionEditDraft } : section
    );
    setQuestionAnswers(updatedSections.map((section) => section.content).join("\n\n"));
    setEditingQuestionIndex(null);
    setQuestionEditDraft("");
    setQuestionStatus("Answer changes saved.");
    window.setTimeout(() => setQuestionStatus(""), 1800);
  }

  // Download generated answers as a Markdown file
  function downloadQuestionAnswers() {
    if (!questionAnswers) return;
    const blob = new Blob([questionAnswers], { type: "text/markdown;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = "notemap-question-answers.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
  }

  // Download Question Solver answers using the same polished PDF layout as Study Notes
  async function downloadQuestionAnswersPdf() {
    if (!questionAnswers) return;

    const container = document.createElement("div");
    container.className = "pdf-document";
    container.style.width = "718px";
    container.style.padding = "0px";
    container.style.boxSizing = "border-box";
    container.style.background = "#ffffff";
    container.style.color = "#263244";
    container.style.fontFamily = "'Noto Sans Devanagari', Arial, sans-serif";
    container.style.fontSize = "14px";
    container.style.lineHeight = "1.8";
    container.style.overflowWrap = "break-word";
    document.body.appendChild(container);

    const root = createRoot(container);

    try {
      root.render(
        <div style={{ fontFamily: "'Noto Sans Devanagari', Arial, sans-serif", color: "#263244", background: "#ffffff" }}>
          <div style={{ borderBottom: "3px solid #635bdb", paddingBottom: 20, marginBottom: 28 }}>
            <div style={{ color: "#635bdb", fontSize: 12, fontWeight: 800, letterSpacing: 2, marginBottom: 8 }}>
              NOTEMAP AI · EXAM PREPARATION WORKSPACE
            </div>
            <h1 style={{ fontSize: 30, lineHeight: 1.35, fontWeight: 800, color: "#18243a", margin: "0 0 10px" }}>
              Question Paper Solutions
            </h1>
            <p style={{ color: "#64748b", fontSize: 12, margin: 0 }}>
              {questionSubject.trim() || "Study Solutions"} · {questionMarks} marks per answer
            </p>
          </div>

          <style>{`
            .question-pdf-content {
              width: 100%;
              max-width: 100%;
              color: #263244;
              font-size: 12px;
              line-height: 1.65;
              overflow-wrap: anywhere;
            }
            .question-pdf-content * {
              box-sizing: border-box;
              max-width: 100%;
            }
            .question-pdf-content h1,
            .question-pdf-content h2,
            .question-pdf-content h4 {
              display: block !important;
              width: 100% !important;
              white-space: normal !important;
              overflow-wrap: anywhere !important;
              page-break-after: avoid !important;
              break-after: avoid-page !important;
              page-break-inside: avoid !important;
              break-inside: avoid-page !important;
            }
            /* Keep diagram headings independent from tall diagrams to avoid blank pages. */
            .question-pdf-content h3 {
              page-break-after: auto !important;
              break-after: auto !important;
              page-break-inside: avoid !important;
              break-inside: avoid-page !important;
            }
            /* Fit each complete Mermaid diagram inside one printable page. */
            .question-pdf-content .mermaid-diagram {
              display: block !important;
              width: 100% !important;
              max-width: 100% !important;
              height: 300px !important;
              max-height: 300px !important;
              overflow: hidden !important;
              page-break-inside: avoid !important;
              break-inside: avoid-page !important;
            }
            .question-pdf-content .mermaid-diagram > div {
              display: flex !important;
              align-items: center !important;
              justify-content: center !important;
              width: 100% !important;
              height: 100% !important;
              overflow: hidden !important;
            }
            .question-pdf-content .mermaid-diagram svg {
              display: block !important;
              width: 100% !important;
              height: 100% !important;
              max-width: 100% !important;
              max-height: 100% !important;
              preserveAspectRatio: xMidYMid meet;
            }
            .question-pdf-content img,
            .question-pdf-content .generated-image-figure img {
              display: block !important;
              width: auto !important;
              max-width: 78% !important;
              height: auto !important;
              max-height: 280px !important;
              object-fit: contain !important;
              margin: 12px auto !important;
            }
            .question-pdf-content .generated-image-figure {
              max-width: 100% !important;
              margin: 12px auto !important;
              padding: 8px !important;
              page-break-inside: avoid !important;
              break-inside: avoid-page !important;
            }
            .question-pdf-content h1 { margin: 24px 0 12px !important; }
            .question-pdf-content h2 { margin: 20px 0 10px !important; }
            .question-pdf-content h3 { margin: 16px 0 8px !important; }
            .question-pdf-content h4 { margin: 14px 0 7px !important; }
            .question-pdf-content p {
              margin: 0 0 9px !important;
              orphans: 3;
              widows: 3;
            }
            .question-pdf-content ul,
            .question-pdf-content ol {
              margin: 6px 0 11px !important;
              padding-left: 20px !important;
            }
            .question-pdf-content li {
              margin: 0 0 5px !important;
              orphans: 2;
              widows: 2;
            }
            .question-pdf-content table {
              display: table !important;
              width: 100% !important;
              max-width: 100% !important;
              table-layout: fixed !important;
              border-collapse: collapse !important;
              margin: 12px 0 !important;
              page-break-inside: auto;
              break-inside: auto;
            }
            .question-pdf-content thead {
              display: table-header-group;
            }
            .question-pdf-content tr {
              page-break-inside: avoid !important;
              break-inside: avoid-page !important;
            }
            .question-pdf-content th,
            .question-pdf-content td {
              min-width: 0 !important;
              max-width: 100% !important;
              padding: 5px 6px !important;
              white-space: normal !important;
              overflow-wrap: anywhere !important;
              word-break: normal !important;
              vertical-align: top !important;
            }
            .question-pdf-content blockquote {
              page-break-inside: avoid !important;
              break-inside: avoid-page !important;
              margin: 12px 0 !important;
            }
            .question-pdf-content pre {
              max-width: 100% !important;
              white-space: pre-wrap !important;
              overflow-wrap: anywhere !important;
              word-break: break-word !important;
              font-size: 9px !important;
              line-height: 1.5 !important;
              page-break-inside: auto;
              break-inside: auto;
            }
            .question-pdf-content img {
              max-width: 100% !important;
              height: auto !important;
            }
            .question-pdf-content hr {
              page-break-after: auto;
              break-after: auto;
            }
            .question-pdf-section-label {
              display: block;
              margin: 18px 0 14px;
              padding: 8px 11px;
              border-left: 4px solid #635bdb;
              border-radius: 4px;
              background: #f1f0ff;
              color: #4338a8;
              font-size: 10px;
              font-weight: 800;
              letter-spacing: .7px;
              page-break-after: avoid;
              break-after: avoid-page;
            }
            .question-pdf-section-next {
              page-break-before: always;
              break-before: page;
            }
          `}</style>
          <div className="question-pdf-content">
            {questionAnswerSections.map((section, sectionIndex) => (
              <section className={`question-pdf-section ${sectionIndex > 0 ? "question-pdf-section-next" : ""}`} key={section.id || sectionIndex}>
                <div className="question-pdf-section-label">
                  QUESTION {String(sectionIndex + 1).padStart(2, "0")} · {section.label}
                </div>
                <ReactMarkdown
              components={{
                code: ({ className, children }) => {
                  const match = /language-(\w+)/.exec(className || "");
                  const source = String(children).replace(/\n$/, "");
                  if (match?.[1]?.toLowerCase() === "mermaid") {
                    return <MermaidDiagram chart={source} />;
                  }
                  return (
                    <code
                      className={className}
                      style={{
                        fontFamily: "monospace",
                        fontSize: className ? "10px" : "0.92em",
                        background: className ? "transparent" : "#f1f5f9",
                        color: className ? "inherit" : "#7c3aed",
                        padding: className ? 0 : "2px 5px",
                        borderRadius: "4px",
                        overflowWrap: "anywhere",
                        whiteSpace: className ? "pre-wrap" : "normal"
                      }}
                    >
                      {children}
                    </code>
                  );
                },
                img: ({ src, alt, ...props }) => {
                  if (src === "generate-image" || src === "notemap-ai-image") {
                    return <GeneratedImage prompt={alt} />;
                  }
                  return <img src={src} alt={alt || ""} style={{ maxWidth: "100%", height: "auto" }} {...props} />;
                },
                h1: ({ children }) => <h1 style={{ display: "block", width: "100%", boxSizing: "border-box", fontSize: 24, fontWeight: 800, color: "#18243a", background: "#f8f7ff", margin: "30px 0 16px", padding: "0 0 11px", borderBottom: "3px solid #635bdb", lineHeight: 1.4, pageBreakAfter: "avoid" }}>{children}</h1>,
                h2: ({ children }) => <h2 style={{ display: "block", width: "100%", boxSizing: "border-box", fontSize: 20, fontWeight: 800, color: "#4338a8", background: "#f1f0ff", padding: "11px 14px", borderLeft: "5px solid #635bdb", borderRadius: 5, margin: "26px 0 14px", lineHeight: 1.45, pageBreakAfter: "avoid" }}>{children}</h2>,
                h3: ({ children }) => <h3 style={{ display: "block", width: "100%", boxSizing: "border-box", fontSize: 16, fontWeight: 800, color: "#176b83", background: "#eff9fb", padding: "8px 11px", borderLeft: "3px solid #2694a8", borderRadius: 4, margin: "20px 0 10px", lineHeight: 1.45, pageBreakAfter: "avoid" }}>✦ {children}</h3>,
                h4: ({ children }) => <h4 style={{ display: "block", width: "100%", boxSizing: "border-box", fontSize: 14, fontWeight: 800, color: "#334155", margin: "16px 0 8px", paddingBottom: 5, borderBottom: "1px solid #dbe3ee", lineHeight: 1.45, pageBreakAfter: "avoid" }}>{children}</h4>,
                p: ({ children }) => <p style={{ fontSize: 12, lineHeight: 1.75, color: "#374151", margin: "0 0 11px", overflowWrap: "anywhere" }}>{children}</p>,
                strong: ({ children }) => <strong style={{ color: "#24205f", fontWeight: 800 }}>{children}</strong>,
                ul: ({ children }) => <ul style={{ paddingLeft: 22, margin: "7px 0 14px" }}>{children}</ul>,
                ol: ({ children }) => <ol style={{ paddingLeft: 24, margin: "7px 0 14px" }}>{children}</ol>,
                li: ({ children }) => <li style={{ fontSize: 12, lineHeight: 1.7, color: "#374151", paddingLeft: 3, marginBottom: 6, overflowWrap: "anywhere" }}>{children}</li>,
                blockquote: ({ children }) => <blockquote style={{ margin: "16px 0", padding: "13px 16px", background: "#eff6ff", borderLeft: "5px solid #3b82f6", borderRadius: 5, color: "#1e40af", pageBreakInside: "avoid" }}>💡 <strong>Key Insight</strong><div>{children}</div></blockquote>,
                table: ({ children }) => <div style={{ display: "block", width: "100%", maxWidth: "100%", boxSizing: "border-box", margin: "16px 0", overflow: "visible" }}><table style={{ display: "table", width: "100%", maxWidth: "100%", boxSizing: "border-box", borderCollapse: "collapse", fontSize: 9, lineHeight: 1.45, tableLayout: "fixed" }}>{children}</table></div>,
                thead: ({ children }) => <thead style={{ background: "#e9e7ff", color: "#312e81" }}>{children}</thead>,
                th: ({ children }) => <th style={{ width: "auto", maxWidth: "100%", border: "1px solid #d6d3f0", padding: "6px 5px", textAlign: "left", verticalAlign: "top", fontWeight: 800, whiteSpace: "normal", overflowWrap: "anywhere", wordBreak: "break-word" }}>{children}</th>,
                td: ({ children }) => <td style={{ width: "auto", maxWidth: "100%", border: "1px solid #e2e8f0", padding: "6px 5px", verticalAlign: "top", color: "#374151", whiteSpace: "normal", overflowWrap: "anywhere", wordBreak: "break-word" }}>{children}</td>,
                pre: ({ children }) => <pre style={{ maxWidth: "100%", boxSizing: "border-box", background: "#172033", color: "#e2e8f0", padding: 14, borderRadius: 8, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 10, lineHeight: 1.6, margin: "14px 0", pageBreakInside: "avoid" }}>{children}</pre>,
                hr: () => <hr style={{ border: 0, borderTop: "1px solid #e2e8f0", margin: "22px 0" }} />,
                a: ({ children }) => <span style={{ color: "#4f46e5" }}>{children}</span>
              }}
                >
                  {section.content}
                </ReactMarkdown>
              </section>
            ))}
          </div>

          <div style={{ marginTop: 35, paddingTop: 15, borderTop: "2px solid #635bdb", textAlign: "center", color: "#64748b", fontSize: 11, fontWeight: 700 }}>
            ✨ Created with NoteMap AI · Learn Without Limits
          </div>
        </div>
      );

      await new Promise((resolve) => setTimeout(resolve, 300));
      await waitForPdfVisuals(container);
      await document.fonts.ready;
      await document.fonts.load('16px "Noto Sans Devanagari"');

      const options = {
        margin: [12, 10, 16, 10],
        filename: "notemap-question-paper-solutions.pdf",
        image: { type: "jpeg", quality: 0.98 },
        html2canvas: {
          scale: 2,
          useCORS: true,
          backgroundColor: "#ffffff",
          logging: false,
          windowWidth: 718
        },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait", compress: true },
        pagebreak: {
          mode: ["css", "legacy"],
          avoid: ["h1", "h2", "h4", "blockquote", "tr", ".mermaid-diagram"]
        }
      };

      const worker = html2pdf().set(options).from(container).toPdf();
      const pdf = await worker.get("pdf");
      const totalPages = pdf.internal.getNumberOfPages();

      for (let page = 1; page <= totalPages; page += 1) {
        pdf.setPage(page);
        const pageWidth = pdf.internal.pageSize.getWidth();
        const pageHeight = pdf.internal.pageSize.getHeight();

        pdf.setGState(new pdf.GState({ opacity: 0.10 }));
        pdf.setTextColor(210, 215, 230);
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(55);
        pdf.text("NoteMap AI", pageWidth / 2, pageHeight / 2, {
          align: "center",
          angle: 35,
          renderingMode: "fill"
        });
        pdf.setGState(new pdf.GState({ opacity: 1 }));

        pdf.setTextColor(120, 130, 145);
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(8);
        pdf.text("NoteMap AI", 12, pageHeight - 6);
        pdf.text(`Page ${page} of ${totalPages}`, pageWidth - 12, pageHeight - 6, { align: "right" });
      }

      await worker.save();
    } catch (error) {
      console.error("Question Solver PDF export failed:", error);
      setQuestionError("Could not create the PDF. Please try again.");
    } finally {
      root.unmount();
      container.remove();
    }
  }

  // PDF Download
  async function downloadPdf(content = result, title = "Your Study Notes") {
    // React passes a click event to bare event handlers. Never treat that event as note content.
    const markdownContent = typeof content === "string" ? content : result;
    if (typeof markdownContent !== "string" || !markdownContent.trim()) {
      console.warn("[NoteMap AI] PDF export skipped because note content is empty.");
      return;
    }

    // Export the complete note for every account type; PDF downloads must never silently truncate content.
    const pdfContent = markdownContent;
    const container = document.createElement("div");

    container.style.width = "794px";
    container.style.padding = "42px";
    container.style.boxSizing = "border-box";
    container.style.background = "#ffffff";
    container.style.color = "#263244";
    container.style.fontFamily =
      "'Noto Sans Devanagari', 'Arial', sans-serif";
    container.style.fontSize = "14px";
    container.style.lineHeight = "1.8";
    container.style.overflowWrap = "break-word";

    document.body.appendChild(container);

    const root = createRoot(container);

    try {
      root.render(
        <div
          className="pdf-document"
          style={{
            fontFamily:
              "'Noto Sans Devanagari', 'Arial', sans-serif",
            color: "#263244",
            background: "#ffffff"
          }}
        >
          <div
            style={{
              borderBottom: "3px solid #635bdb",
              paddingBottom: "20px",
              marginBottom: "28px"
            }}
          >
            <div
              style={{
                color: "#635bdb",
                fontSize: "12px",
                fontWeight: 800,
                letterSpacing: "2px",
                marginBottom: "8px"
              }}
            >
              NOTEMAP AI · YOUR LEARNING COMPANION
            </div>

            <h1
              style={{
                fontSize: "30px",
                lineHeight: 1.35,
                fontWeight: 800,
                color: "#18243a",
                margin: "0 0 10px"
              }}
            >
              📚 {title}
            </h1>

            <p
              style={{
                color: "#64748b",
                fontSize: "12px",
                margin: 0
              }}
            >
              Learn better. Revise smarter. Achieve more.
            </p>
          </div>

          <style>{`
            /* Never crop note content at PDF page boundaries. */
            .pdf-document h1,
            .pdf-document h2,
            .pdf-document h3,
            .pdf-document h4 {
              page-break-after: avoid !important;
              break-after: avoid-page !important;
            }
            .pdf-document p,
            .pdf-document li,
            .pdf-document blockquote,
            .pdf-document pre,
            .pdf-document table,
            .pdf-document .table-wrapper {
              page-break-inside: auto !important;
              break-inside: auto !important;
              overflow: visible !important;
            }
            .pdf-document pre {
              white-space: pre-wrap !important;
              overflow-wrap: anywhere !important;
              word-break: break-word !important;
            }
            /* Let diagrams use their natural height instead of clipping to a fixed box. */
            .pdf-document .mermaid-diagram {
              display: block !important;
              width: 100% !important;
              height: auto !important;
              max-height: none !important;
              overflow: visible !important;
              page-break-inside: auto !important;
              break-inside: auto !important;
            }
            .pdf-document .mermaid-diagram > div {
              display: flex !important;
              align-items: center !important;
              justify-content: center !important;
              width: 100% !important;
              height: auto !important;
              overflow: visible !important;
            }
            .pdf-document .mermaid-diagram svg {
              display: block !important;
              width: 100% !important;
              height: auto !important;
              max-width: 100% !important;
              max-height: none !important;
            }
            .pdf-document img,
            .pdf-document .generated-image-figure img {
              display: block !important;
              width: auto !important;
              max-width: 78% !important;
              height: auto !important;
              max-height: none !important;
              object-fit: contain !important;
              margin: 12px auto !important;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            .pdf-document .generated-image-figure {
              max-width: 100% !important;
              margin: 12px auto !important;
              padding: 8px !important;
              page-break-inside: auto !important;
              break-inside: auto !important;
            }
          `}</style>
          <ReactMarkdown
            components={{
              code: ({ className, children, ...props }) => {
                  const match = /language-(\w+)/.exec(className || "");
                  const source = String(children).replace(/\n$/, "");
                  if (match?.[1]?.toLowerCase() === "mermaid") {
                    return <MermaidDiagram chart={source} />;
                  }
                  if (!className) return <code style={{ fontFamily: "monospace", fontSize: "0.92em", background: "#f1f5f9", color: "#7c3aed", padding: "2px 5px", borderRadius: "4px" }}>{children}</code>;
                  return <pre style={{ background: "#172033", color: "#e2e8f0", padding: "14px", borderRadius: "8px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: "10px", lineHeight: 1.6, margin: "14px 0" }}><code>{children}</code></pre>;
                },
                img: ({ src, alt, ...props }) => {
                  if (src === "generate-image" || src === "notemap-ai-image") {
                    return <GeneratedImage prompt={alt} />;
                  }
                  return <img src={src} alt={alt || ""} style={{ maxWidth: "100%", height: "auto" }} {...props} />;
                },
              h1: ({ children }) => (
                <h1
                  style={{
                    fontSize: "25px",
                    fontWeight: 800,
                    color: "#18243a",
                    marginTop: "30px",
                    marginBottom: "16px",
                    paddingBottom: "10px",
                    borderBottom: "2px solid #635bdb",
                    lineHeight: 1.4,
                    pageBreakAfter: "avoid"
                  }}
                >
                  {children}
                </h1>
              ),

              h2: ({ children }) => (
                <h2
                  style={{
                    fontSize: "21px",
                    fontWeight: 800,
                    color: "#4338a8",
                    background: "#f1f0ff",
                    padding: "12px 15px",
                    borderLeft: "5px solid #635bdb",
                    borderRadius: "5px",
                    marginTop: "28px",
                    marginBottom: "15px",
                    lineHeight: 1.5,
                    pageBreakAfter: "avoid"
                  }}
                >
                  {children}
                </h2>
              ),

              h3: ({ children }) => (
                <h3
                  style={{
                    fontSize: "17px",
                    fontWeight: 750,
                    color: "#176b83",
                    marginTop: "22px",
                    marginBottom: "10px",
                    pageBreakAfter: "avoid"
                  }}
                >
                  ✦ {children}
                </h3>
              ),

              h4: ({ children }) => (
                <h4
                  style={{
                    fontSize: "15px",
                    fontWeight: 750,
                    color: "#334155",
                    marginTop: "16px",
                    marginBottom: "8px",
                    pageBreakAfter: "avoid"
                  }}
                >
                  {children}
                </h4>
              ),

              p: ({ children }) => (
                <p
                  style={{
                    fontSize: "13px",
                    lineHeight: 1.85,
                    color: "#374151",
                    marginBottom: "13px"
                  }}
                >
                  {children}
                </p>
              ),

              strong: ({ children }) => (
                <strong
                  style={{
                    color: "#24205f",
                    fontWeight: 800
                  }}
                >
                  {children}
                </strong>
              ),

              ul: ({ children }) => (
                <ul
                  style={{
                    paddingLeft: "23px",
                    marginTop: "8px",
                    marginBottom: "16px"
                  }}
                >
                  {children}
                </ul>
              ),

              ol: ({ children }) => (
                <ol
                  style={{
                    paddingLeft: "25px",
                    marginTop: "8px",
                    marginBottom: "16px"
                  }}
                >
                  {children}
                </ol>
              ),

              li: ({ children }) => (
                <li
                  style={{
                    fontSize: "13px",
                    lineHeight: 1.8,
                    color: "#374151",
                    paddingLeft: "4px",
                    marginBottom: "7px"
                  }}
                >
                  {children}
                </li>
              ),

              blockquote: ({ children }) => (
                <blockquote
                  style={{
                    margin: "18px 0",
                    padding: "15px 18px",
                    background: "#eff6ff",
                    borderLeft: "5px solid #3b82f6",
                    borderRadius: "5px",
                    color: "#1e40af",
                  }}
                >
                  💡 <strong>Key Insight</strong>
                  <div>{children}</div>
                </blockquote>
              ),

              table: ({ children }) => (
                <div
                  style={{
                    width: "100%",
                    margin: "18px 0",
                    overflowWrap: "anywhere"
                  }}
                >
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: "11px",
                      lineHeight: 1.6,
                      tableLayout: "fixed"
                    }}
                  >
                    {children}
                  </table>
                </div>
              ),

              thead: ({ children }) => (
                <thead
                  style={{
                    background: "#e9e7ff",
                    color: "#312e81"
                  }}
                >
                  {children}
                </thead>
              ),

              th: ({ children }) => (
                <th
                  style={{
                    border: "1px solid #d6d3f0",
                    padding: "10px 8px",
                    textAlign: "left",
                    fontWeight: 800
                  }}
                >
                  {children}
                </th>
              ),

              td: ({ children }) => (
                <td
                  style={{
                    border: "1px solid #e2e8f0",
                    padding: "9px 8px",
                    verticalAlign: "top",
                    color: "#374151"
                  }}
                >
                  {children}
                </td>
              ),

              pre: ({ children }) => (
                <pre
                  style={{
                    background: "#172033",
                    color: "#e2e8f0",
                    padding: "16px",
                    borderRadius: "8px",
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    fontSize: "11px",
                    lineHeight: 1.7,
                    margin: "15px 0",
                    pageBreakInside: "auto"
                  }}
                >
                  {children}
                </pre>
              ),


              hr: () => (
                <hr
                  style={{
                    border: 0,
                    borderTop: "1px solid #e2e8f0",
                    margin: "25px 0"
                  }}
                />
              ),

              a: ({ children }) => (
                <span style={{ color: "#4f46e5" }}>
                  {children}
                </span>
              )
            }}
          >
            {pdfContent}
          </ReactMarkdown>

          <div
            style={{
              marginTop: "35px",
              paddingTop: "15px",
              borderTop: "2px solid #635bdb",
              textAlign: "center",
              color: "#64748b",
              fontSize: "11px",
              fontWeight: 700
            }}
          >
            ✨ Created with NoteMap AI · Learn Without Limits
          </div>
        </div>
      );

      await new Promise((resolve) => setTimeout(resolve, 300));
      await waitForPdfVisuals(container);

      await document.fonts.ready;
      await document.fonts.load('16px "Noto Sans Devanagari"');

      const options = {
        margin: [12, 10, 16, 10],
        filename: `${String(title || "notemap-study-notes").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "notemap-study-notes"}.pdf`,
        image: {
          type: "jpeg",
          quality: 0.98
        },
        html2canvas: {
          scale: 2,
          useCORS: true,
          backgroundColor: "#ffffff",
          logging: false,
          windowWidth: 794
        },
        jsPDF: {
          unit: "mm",
          format: "a4",
          orientation: "portrait",
          compress: true
        },
        pagebreak: {
          mode: ["css", "legacy"],
          // Avoid splitting headings only. Large code blocks, quotes and table rows must
          // be allowed to flow across pages or html2pdf can omit their overflow.
          avoid: ["h1", "h2", "h3", "h4"]
        }
      };

      const worker = html2pdf()
        .set(options)
        .from(container)
        .toPdf();

      const pdf = await worker.get("pdf");
      const totalPages = pdf.internal.getNumberOfPages();

      for (let page = 1; page <= totalPages; page++) {
        pdf.setPage(page);

        const pageWidth = pdf.internal.pageSize.getWidth();
        const pageHeight = pdf.internal.pageSize.getHeight();

        pdf.setGState(new pdf.GState({ opacity: 0.10 }));
        pdf.setTextColor(210, 215, 230);
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(55);

        pdf.text("NoteMap AI", pageWidth / 2, pageHeight / 2, {
          align: "center",
          angle: 35,
          renderingMode: "fill"
        });

        pdf.setGState(new pdf.GState({ opacity: 1 }));

        pdf.setTextColor(120, 130, 145);
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(8);

        pdf.text("NoteMap AI", 12, pageHeight - 6);

        pdf.text(
          `Page ${page} of ${totalPages}`,
          pageWidth - 12,
          pageHeight - 6,
          { align: "right" }
        );
      }

      if (authUser) {
        const fullPdfBlob = pdf.output("blob");
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(title || "Your Study Notes") + "\n" + markdownContent));
        const pdfHash = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
        const accessResponse = await fetch("/api/pdf-access", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ pdfHash })
        });
        const access = await accessResponse.json().catch(() => ({}));
        if (!accessResponse.ok) throw new Error(access.error || "Could not verify PDF access.");
        if (access.allowed) {
          const objectUrl = URL.createObjectURL(fullPdfBlob);
          const anchor = document.createElement("a");
          anchor.href = objectUrl;
          anchor.download = options.filename;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        } else {
          for (let page = totalPages; page > 1; page -= 1) pdf.deletePage(page);
          const previewUrl = URL.createObjectURL(pdf.output("blob"));
          setPdfPaywallPreviewUrl((previous) => { if (previous) URL.revokeObjectURL(previous); return previewUrl; });
          setPdfPaywallBlob(fullPdfBlob);
          setPdfPaywallHash(pdfHash);
          setPdfPaywallTitle(title || "Your Study Notes");
          setPdfPaywallFilename(options.filename);
          setPdfPaywallMessage("");
          setPdfPaywallOpen(true);
        }
      } else {
        // Guest preview remains limited to the first page until the user creates an account.
        if (totalPages !== 1) throw new Error("Guest preview exceeded the one-page limit.");
        const previewUrl = URL.createObjectURL(pdf.output("blob"));
        setPdfPreviewUrl((previous) => {
          if (previous) URL.revokeObjectURL(previous);
          return previewUrl;
        });
        setPdfPreviewTitle(title || "Your Study Notes");
      }
    } catch (error) {
      console.error("PDF generation failed:", error);
      alert("PDF generate nahi ho payi. Please try again.");
    } finally {
      root.unmount();
      container.remove();
    }
  }

  // Markdown Download
  function downloadTxt(content = result, title = "notemap-study-notes") {
    if (!content) return;

    const utf8Content = "\uFEFF" + content;
    const blob = new Blob([utf8Content], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    const objectUrl = URL.createObjectURL(blob);
    const filename = String(title || "notemap-study-notes").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "notemap-study-notes";

    a.href = objectUrl;
    a.download = `${filename}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  async function copyNoteContent(content) {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopyStatus("Copied");
    } catch (error) {
      const textArea = document.createElement("textarea");
      textArea.value = content;
      textArea.style.position = "fixed";
      textArea.style.opacity = "0";
      document.body.appendChild(textArea);
      textArea.select();
      const copied = document.execCommand("copy");
      textArea.remove();
      setCopyStatus(copied ? "Copied" : "Copy failed");
    }
    window.setTimeout(() => setCopyStatus(""), 1800);
  }

  function toggleSectionBookmark(noteId, headingId, headingText) {
    setNotes((previous) => previous.map((note) => {
      if (note.id !== noteId) return note;
      const bookmarks = note.bookmarkedSections || [];
      const exists = bookmarks.some((item) => item.id === headingId);
      const nextBookmarks = exists
        ? bookmarks.filter((item) => item.id !== headingId)
        : [...bookmarks, { id: headingId, title: headingText }];
      return { ...note, bookmarkedSections: nextBookmarks };
    }));
    setPreviewNote((previous) => {
      if (!previous || previous.id !== noteId) return previous;
      const bookmarks = previous.bookmarkedSections || [];
      const exists = bookmarks.some((item) => item.id === headingId);
      return {
        ...previous,
        bookmarkedSections: exists
          ? bookmarks.filter((item) => item.id !== headingId)
          : [...bookmarks, { id: headingId, title: headingText }]
      };
    });
  }

  function jumpToNoteSection(headingId) {
    document.getElementById(headingId)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Bookmark toggle
  function toggleSaved(noteId) {
    setNotes((previous) =>
      previous.map((note) =>
        note.id === noteId
          ? { ...note, saved: !note.saved }
          : note
      )
    );
  }

  // Bulk library actions
  function toggleNoteSelection(noteId) {
    setSelectedNoteIds((previous) => previous.includes(noteId)
      ? previous.filter((id) => id !== noteId)
      : [...previous, noteId]);
  }

  function bulkMoveNotes(collectionName) {
    if (!selectedNoteIds.length) return;
    setNotes((previous) => previous.map((note) => selectedNoteIds.includes(note.id)
      ? { ...note, collection: collectionName }
      : note));
    setSelectedNoteIds([]);
  }

  function bulkToggleSaved() {
    if (!selectedNoteIds.length) return;
    const selected = notes.filter((note) => selectedNoteIds.includes(note.id));
    const shouldSave = !selected.every((note) => note.saved);
    setNotes((previous) => previous.map((note) => selectedNoteIds.includes(note.id)
      ? { ...note, saved: shouldSave }
      : note));
    setSelectedNoteIds([]);
  }

  function bulkDeleteNotes() {
    if (!selectedNoteIds.length) return;
    const confirmed = window.confirm(`Delete ${selectedNoteIds.length} selected notes? This cannot be undone.`);
    if (!confirmed) return;
    setNotes((previous) => previous.filter((note) => !selectedNoteIds.includes(note.id)));
    if (previewNote && selectedNoteIds.includes(previewNote.id)) setPreviewNote(null);
    setSelectedNoteIds([]);
  }

  // Change note collection
  function changeNoteCollection(noteId, collectionName) {
    setNotes((previous) =>
      previous.map((note) =>
        note.id === noteId
          ? { ...note, collection: collectionName }
          : note
      )
    );
  }

  function deleteNote(noteId) {
    const noteToDelete = notes.find((note) => note.id === noteId);
    if (!noteToDelete) return;

    const confirmed = window.confirm(`Delete "${noteToDelete.title}"? This action cannot be undone.`);
    if (!confirmed) return;

    setNotes((previous) => previous.filter((note) => note.id !== noteId));
    if (previewNote?.id === noteId) setPreviewNote(null);
  }

  function wrapNoteEditorSelection(before, after) {
    const editor = noteEditorRef.current;
    if (!editor) return;
    const start = editor.selectionStart ?? 0;
    const end = editor.selectionEnd ?? 0;
    const value = String(editingNote?.content || "");
    const selected = value.slice(start, end);
    const replacement = before + selected + after;
    const next = value.slice(0, start) + replacement + value.slice(end);
    setEditingNote((previous) => ({ ...previous, content: next }));
    requestAnimationFrame(() => {
      editor.focus();
      const cursor = start + replacement.length;
      editor.setSelectionRange(cursor, cursor);
    });
  }

  function saveNoteEdits(event) {
    event.preventDefault();
    if (!editingNote?.title?.trim()) return;
    const previousNote = notes.find((note) => note.id === editingNote.id);
    const contentChanged = previousNote && String(previousNote.content || "") !== String(editingNote.content || "");
    const history = Array.isArray(editingNote.versionHistory) ? editingNote.versionHistory : [];
    const updatedNote = {
      ...editingNote,
      title: editingNote.title.trim(),
      subject: editingNote.subject.trim() || "General",
      tag: editingNote.tag.trim() || "Personal notes",
      versionHistory: contentChanged
        ? [{ content: previousNote.content || "", savedAt: new Date().toISOString() }, ...history].slice(0, 20)
        : history,
      updatedAt: new Date().toISOString()
    };
    setNotes((previous) => previous.map((note) => note.id === updatedNote.id ? updatedNote : note));
    if (previewNote?.id === updatedNote.id) setPreviewNote(updatedNote);
    setEditingNote(null);
  }

  // Reusable note card
  function renderNoteCard(note) {
    return (
      <article className={`note-card ${selectedNoteIds.includes(note.id) ? "note-card-selected" : ""}`} key={note.id}>
        <label className="note-select-control"><input type="checkbox" checked={selectedNoteIds.includes(note.id)} onChange={() => toggleNoteSelection(note.id)} aria-label={`Select ${note.title}`} /><span>Select</span></label>
        <div className={`note-icon ${note.color}`}>
          <FiFileText />
        </div>

        <div className="note-card-top">
          <span>{note.subject}</span>

          <button
            className="note-save-button"
            title={note.saved ? "Remove from saved" : "Save note"}
            aria-label={note.saved ? "Remove from saved" : "Save note"}
            onClick={() => toggleSaved(note.id)}
          >
            <FiBookmark
              fill={note.saved ? "currentColor" : "none"}
            />
          </button>
        </div>

        <h4>{note.title}</h4>
        <p className="note-card-excerpt">{note.content?.replace(/[#>*_]/g, " ").replace(/\s+/g, " ").trim() || "Open this note to view its study material and details."}</p>

        <StyledSelect
          className="note-collection-select"
          aria-label={`Move ${note.title} to collection`}
          value={note.collection || "Uncategorized"}
          onChange={(e) => changeNoteCollection(note.id, e.target.value)}
        >
          <option value="Uncategorized">Uncategorized</option>

          {collections.map((collection) => (
            <option key={collection.id} value={collection.name}>
              {collection.name}
            </option>
          ))}
        </StyledSelect>

        <div className="note-card-actions">
          <button type="button" onClick={() => setPreviewNote(note)}>Open</button>
          <button type="button" className="note-edit-button" onClick={() => setEditingNote({ ...note })}>Edit</button>
          <button
            type="button"
            className="note-delete-button"
            onClick={() => deleteNote(note.id)}
            aria-label={`Delete ${note.title}`}
            title="Delete note"
          >
            Delete
          </button>
        </div>

        <div className="note-card-footer">
          <span>{note.date}</span>
          <span className="note-tag">{note.tag}</span>
        </div>
      </article>
    );
  }

// Page headings
  const pageInfo = {
    "My notes": {
      kicker: "YOUR COMPLETE LIBRARY",
      title: "My notes",
      description: "Manage and organize all your generated study notes."
    },
    Recent: {
      kicker: "YOUR LATEST ACTIVITY",
      title: "Recently added notes",
      description: "Your newest study notes, sorted by creation time."
    },
    Saved: {
      kicker: "YOUR BOOKMARKED NOTES",
      title: "Saved notes",
      description: "All the notes you have bookmarked for quick access."
    }
  };

  if (authModalOpen) {
    return (
      <main className={`auth-screen ${settings.theme === "dark" ? "dark-theme" : ""}`}>
        <div className="auth-decoration auth-decoration-one" /><div className="auth-decoration auth-decoration-two" />
        <section className="auth-layout">
          <div className="auth-story">
            <div className="auth-brand-wrap"><button type="button" className="auth-back-button" onClick={() => { setAuthModalOpen(false); setAuthError(""); setAuthPassword(""); }} aria-label="Back to workspace"><FiArrowLeft /><span>Back</span></button><a className="auth-brand" href="/" aria-label="NoteMap AI home"><span className="auth-brand-mark"><FiBookOpen /></span><span>NoteMap <b>AI</b></span></a></div>
            <div className="auth-story-copy">
              <span className="auth-eyebrow"><i /> YOUR PERSONAL AI STUDY SPACE</span>
              <h1>Turn every lesson into <em>lasting knowledge.</em></h1>
              <p>Bring your learning together. Create structured notes, visualize complex topics, and build a study routine that works for you.</p>
              <div className="auth-feature-list">
                <div><span><FiFileText /></span><section><strong>Smarter study notes</strong><small>Organize lessons into clear, searchable knowledge.</small></section></div>
                <div><span><FiGitBranch /></span><section><strong>Visual learning</strong><small>Understand difficult concepts with AI diagrams.</small></section></div>
                <div><span><FiTarget /></span><section><strong>Focused revision</strong><small>Keep your notes, plans, and progress in one place.</small></section></div>
              </div>
            </div>
            <p className="auth-story-footer">Made for curious minds <b>✦</b> © 2026 NoteMap AI</p>
          </div>
          <section className="auth-panel">
            <div className="auth-panel-top"><span>WELCOME TO NOTEMAP AI</span><span className="auth-secure"><FiCheckCircle /> Secure account</span></div>
            <div className="auth-form-heading"><h2>{authMode === "register" ? "Create your account" : authMode === "forgot" ? "Reset your password" : authMode === "reset" ? "Choose a new password" : "Welcome back"}</h2><p>{authMode === "register" ? "Start building your personal learning space." : authMode === "forgot" ? "We will email you a secure, time-limited reset link." : authMode === "reset" ? "Your reset link is valid for 30 minutes." : "Sign in to continue your learning journey."}</p></div>
            {!["forgot", "reset"].includes(authMode) && <div className="auth-tabs" role="tablist" aria-label="Account access">
              <button type="button" className={authMode === "login" ? "active" : ""} onClick={() => { setAuthMode("login"); setAuthError(""); }}>Sign in</button>
              <button type="button" className={authMode === "register" ? "active" : ""} onClick={() => { setAuthMode("register"); setAuthError(""); }}>Create account</button>
            </div>}
            <form className="auth-form" onSubmit={submitAuth}>
              {authMode === "register" && <label>Your name<span className="auth-input-wrap"><FiBookOpen /><input autoComplete="name" value={authName} onChange={(event) => setAuthName(event.target.value)} placeholder="Enter your full name" minLength={2} maxLength={80} required /></span></label>}
              {authMode !== "reset" && <label>Email address<span className="auth-input-wrap"><FiBell /><input type="email" autoComplete="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} placeholder="you@example.com" maxLength={254} required /></span></label>}
              {authMode !== "forgot" && <label>{authMode === "reset" ? "New password" : "Password"}<span className="auth-input-wrap"><FiCheckCircle /><input type="password" autoComplete={["register", "reset"].includes(authMode) ? "new-password" : "current-password"} value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} placeholder={authMode === "register" ? "Create a strong password" : "Enter your password"} minLength={8} maxLength={128} required /></span></label>}
              {["register", "reset"].includes(authMode) && <small className="auth-password-hint">Use at least 8 characters.</small>}
              {authError && <div className="auth-alert" role="alert">{authError}</div>}
              {authNotice && <div className="auth-notice" role="status">{authNotice}</div>}
              <button className="auth-submit" type="submit" disabled={authBusy || authStatus === "unavailable"}>{authBusy ? <><span className="auth-button-spinner" /> Please wait...</> : authMode === "register" ? "Create your account" : authMode === "forgot" ? "Send reset link" : authMode === "reset" ? "Update password" : "Sign in to NoteMap"} <span>→</span></button>
            </form>
            {authMode === "login" && <div className="auth-extra-actions"><button type="button" className="auth-forgot-link" onClick={() => { setAuthMode("forgot"); setAuthError(""); setAuthNotice(""); }}>Forgot password?</button><div className="auth-divider" aria-hidden="true"><span>OR</span></div><div ref={googleButtonRef} className="google-signin-button" aria-label="Continue with Google" /></div>}
            {["forgot", "reset"].includes(authMode) && <button type="button" className="auth-back-login" onClick={() => { setAuthMode("login"); setAuthError(""); setAuthNotice(""); }}>Back to sign in</button>}
            {authStatus === "unavailable" && <div className="auth-setup-note"><strong>Account service is temporarily unavailable</strong><p>NoteMap AI could not verify your session. Check the database connection and authentication service configuration in Vercel, then retry. If the problem continues, inspect the latest <code>/api/auth</code> function logs.</p></div>}
            <p className="auth-terms">Your account session is protected with a secure, HttpOnly cookie.</p>
          </section>
        </section>
      </main>
    );
  }

  return (
    <div
      className={`app-shell ${settings.theme === "dark" ? "dark-theme" : ""} ${!sidebarVisible ? "sidebar-collapsed" : ""}`}
    >
      {/* Sidebar */}
      <aside
        className={`sidebar ${
          mobileNav ? "sidebar-open" : ""
        }`}
      >
        <div className="brand">
          <a
            className="sidebar-brand-home"
            href={window.location.href}
            onClick={(event) => {
              event.preventDefault();
              window.location.replace(window.location.href);
            }}
            aria-label="Refresh NoteMap AI"
            title="Refresh page"
          >
            <span className="brand-mark">
              <FiBookOpen />
            </span>
            <span>
              NoteMap<span className="brand-ai"> AI</span>
            </span>
          </a>

          <button
            className="sidebar-collapse-toggle"
            type="button"
            onClick={() => {
              if (window.matchMedia("(max-width: 760px)").matches) {
                setMobileNav(false);
              } else {
                setSidebarVisible(false);
              }
            }}
            aria-label="Hide sidebar"
            title="Hide sidebar"
          >
            <FiMenu />
          </button>

          <button
            className="mobile-close"
            onClick={() => setMobileNav(false)}
          >
            <FiX />
          </button>
        </div>

        {!authUser && <button type="button" className="nav-link guest-signin-link" onClick={() => { setAuthMode("login"); setAuthModalOpen(true); }}><FiCheckCircle /><span>Sign in / Create account</span></button>}
        <div className="workspace-label">WORKSPACE</div>

        <nav>
          {nav.map((item) => (
            <button
              key={item.label}
              className={`nav-link ${
                active === item.label ? "active" : ""
              }`}
              onClick={() => navigateTo(item.label)}
            >
              {item.icon}
              <span>{item.label}</span>

              {item.label === "My notes" && (
                <small>{notes.length}</small>
              )}

              {item.label === "Saved" && notes.some((n) => n.saved) && (
                <small>{notes.filter((n) => n.saved).length}</small>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-divider" />

        <div className="workspace-label">YOUR SPACE</div>

        <button
          className={`nav-link ${
            active === "Collections" ? "active" : ""
          }`}
          onClick={() => navigateTo("Collections")}
        >
          <FiBookmark />
          <span>Collections</span>
        </button>

        <button
          className={`nav-link ${
            active === "Settings" ? "active" : ""
          }`}
          onClick={() => navigateTo("Settings")}
        >
          <FiSettings />
          <span>Settings</span>
        </button>

        <div className="sidebar-bottom">
          {!isProActive && (
            <div className="upgrade-card">
              <div className="upgrade-icon">
                <FiZap />
              </div>

              <strong>Study without limits</strong>

              <p>
                Free plan: 5 AI notes, 3 diagrams and 3 quizzes per day.
                Upgrade to Pro for higher limits when subscriptions launch.
              </p>

              <button type="button" onClick={() => navigateTo("Pro")}>
                Explore Pro
              </button>
            </div>
          )}

          <button
            className="profile profile-card"
            type="button"
            onClick={() => navigateTo("Profile")}
            aria-label="Open profile page"
            title="Open profile"
          >
            <span className="avatar profile-avatar">
              {settings.profilePicture ? (
                <img src={settings.profilePicture} alt="" />
              ) : (
                (settings.profileName.trim() || "U")
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((part) => part[0]?.toUpperCase())
                  .join("")
              )}
            </span>

            <span className="profile-copy">
              <strong>{settings.profileName.trim() || "Your name"}</strong>
              <small>{authUser?.email || "Guest workspace"}</small>
            </span>

            <span className="profile-plan">{isProActive ? "PRO" : "FREE"}</span>
          </button>
          {authUser && <button className="auth-signout-link" type="button" onClick={signOut}>Sign out <FiArrowLeft /></button>}
        </div>
      </aside>

      {mobileNav && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileNav(false)}
        />
      )}

      {/* Main Area */}
      <main className="main-area">
        {/* Topbar */}
        <header className="topbar">
          {!sidebarVisible && (
            <button
              className="desktop-sidebar-toggle"
              type="button"
              onClick={() => setSidebarVisible(true)}
              aria-label="Show sidebar"
              aria-expanded={false}
              title="Show sidebar"
            >
              <FiMenu />
            </button>
          )}
          <button
            className="mobile-menu"
            onClick={() => setMobileNav(true)}
          >
            <FiMenu />
          </button>

          {(!mobileNav && (!sidebarVisible || window.matchMedia("(max-width: 760px)").matches)) && <button
            className="breadcrumb topbar-brand"
            type="button"
            onClick={() => window.location.replace(window.location.href)}
            aria-label="Refresh NoteMap AI"
            title="Refresh page"
          >
            <span className="brand">
              <span className="brand-mark">
                <FiBookOpen />
              </span>
              <span>
                NoteMap<span className="brand-ai"> AI</span>
              </span>
            </span>
          </button>}

          <div className="top-actions">
            {["My notes", "Recent", "Saved"].includes(active) && (
              <label className="notes-sort-control">
                <FiSliders aria-hidden="true" />
                <span className="sr-only">Sort notes</span>
                <StyledSelect
                  aria-label="Sort notes"
                  value={noteSort}
                  onChange={(e) => setNoteSort(e.target.value)}
                >
                  <option value="newest">Newest</option>
                  <option value="oldest">Oldest</option>
                  <option value="title">A–Z</option>
                </StyledSelect>
              </label>
            )}

            <div className="search-box">
              <FiSearch />

              <input
                placeholder="Search your notes..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <button
              className="icon-button theme-toggle"
              type="button"
              onClick={() =>
                setSettings((previous) => ({
                  ...previous,
                  theme: previous.theme === "dark" ? "light" : "dark"
                }))
              }
              aria-label={settings.theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={settings.theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            >
              {settings.theme === "dark" ? <FiSun /> : <FiMoon />}
            </button>

            <div className="notification-wrapper" ref={notificationPanelRef}>
              <button
                className={`icon-button notification ${notificationOpen ? "notification-active" : ""}`}
                type="button"
                onClick={() => setNotificationOpen((open) => !open)}
                aria-label={unreadNotificationCount ? `Notifications, ${unreadNotificationCount} unread` : "Notifications"}
                aria-expanded={notificationOpen}
                aria-haspopup="dialog"
                title="Notifications"
              >
                <FiBell />
                {unreadNotificationCount > 0 && <span className="notification-count">{unreadNotificationCount > 9 ? "9+" : unreadNotificationCount}</span>}
              </button>

              {notificationOpen && (
                <section className="notification-panel" role="dialog" aria-label="Notifications">
                  <div className="notification-panel-header">
                    <div><h3>Notifications</h3><p>{unreadNotificationCount ? `${unreadNotificationCount} unread notification${unreadNotificationCount === 1 ? "" : "s"}` : "You're all caught up"}</p></div>
                    <span className="notification-bell-icon"><FiBell /></span>
                  </div>
                  {notifications.length > 0 ? (
                    <>
                      <div className="notification-panel-actions">
                        <button type="button" onClick={markAllNotificationsRead} disabled={unreadNotificationCount === 0}>Mark all as read</button>
                        <button type="button" onClick={() => setNotifications([])}>Clear all</button>
                      </div>
                      <div className="notification-list">
                        {notifications.map((item) => (
                          <button
                            type="button"
                            className={`notification-item ${item.read ? "is-read" : "is-unread"}`}
                            key={item.id}
                            onClick={() => markNotificationRead(item.id)}
                          >
                            <span className={`notification-item-icon notification-${item.type}`}>{item.type === "quiz" ? <FiCheckCircle /> : item.type === "plan" ? <FiCalendar /> : <FiBookOpen />}</span>
                            <span className="notification-item-copy"><strong>{item.title}</strong><small>{item.message}</small><time>{new Date(item.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</time></span>
                            {!item.read && <i className="notification-unread-dot" />}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="notification-empty">
                      <span><FiBell /></span>
                      <strong>No notifications yet</strong>
                      <p>Updates about your notes, study plans and quiz activity will appear here.</p>
                    </div>
                  )}
                  <div className="notification-panel-footer">Your notifications are saved on this device</div>
                </section>
              )}
            </div>

            <button
              className="top-avatar top-avatar-button"
              type="button"
              onClick={() => navigateTo("Profile")}
              aria-label="Open profile page"
              title="Open profile"
            >
              {settings.profilePicture ? (
                <img src={settings.profilePicture} alt="" />
              ) : (
                (settings.profileName.trim() || "U")
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((part) => part[0]?.toUpperCase())
                  .join("")
              )}
            </button>
          </div>
        </header>

        {active !== "Overview" && pageHistory.length > 0 && (
          <div className="page-back-row">
            <button
              className="page-back-button"
              type="button"
              onClick={navigateBack}
              aria-label={`Go back to ${pageHistory[pageHistory.length - 1]}`}
              title={`Back to ${pageHistory[pageHistory.length - 1]}`}
            >
              <FiArrowLeft />
              <span>Back</span>
            </button>
          </div>
        )}

        {/* OVERVIEW PAGE */}
        {active === "Overview" && (
          <>
            <section className="welcome-row">
              <div>
                <div className="eyebrow">
                  <span className="eyebrow-dot" />
                  YOUR PERSONAL AI STUDY SPACE
                </div>

                <h1>
                  Make learning <span>stick.</span>
                </h1>

                <p>
                  Turn what you watch into notes you'll actually
                  want to revisit.
                </p>
              </div>

              <div className="date-pill">
                <FiClock />
                Your learning workspace
              </div>
            </section>

            {/* Hero */}
            <section className="hero-card">
              <div className="hero-copy">
                <div className="hero-chip">
                  <FiZap /> AI-POWERED NOTE MAKER
                </div>

                <h2>
                  From video to
                  <br />
                  <em>“I get it.”</em>
                </h2>

                <p>
                  Drop in a YouTube lecture. Get structured notes,
                  key takeaways and revision-ready content in minutes.
                </p>

                <div className="hero-points">
                  <span>
                    <FiCheckCircle /> Clear explanations
                  </span>

                  <span>
                    <FiCheckCircle /> Built for revision
                  </span>
                </div>
              </div>

              <div className="hero-art">
                <div className="orbit orbit-one" />
                <div className="orbit orbit-two" />

                <div className="floating-note note-back">
                  <span className="mini-line" />
                  <span className="mini-line short" />
                  <span className="mini-line" />
                  <span className="mini-line tiny" />
                </div>

                <div className="floating-note note-front">
                  <div className="note-head">
                    <span>✦</span> YOUR NOTES
                  </div>

                  <div className="note-title">
                    The big picture
                  </div>

                  <div className="mini-line" />
                  <div className="mini-line short" />

                  <div className="note-highlight">
                    Key concept unlocked
                  </div>

                  <div className="mini-line" />
                  <div className="mini-line tiny" />
                </div>

                <div className="sparkle sparkle-a">✳</div>
                <div className="sparkle sparkle-b">✦</div>
              </div>
            </section>

            {/* Workspace snapshot */}
            <section className="workspace-snapshot" aria-label="Workspace overview">
              <div className="snapshot-heading">
                <div>
                  <div className="section-kicker">YOUR LEARNING AT A GLANCE</div>
                  <h3>Workspace snapshot</h3>
                </div>
                <span className="snapshot-live"><span /> LIVE OVERVIEW</span>
              </div>
              <div className="snapshot-grid">
                <button className="snapshot-card snapshot-purple" onClick={() => navigateTo("My notes")}>
                  <span className="snapshot-icon"><FiBookOpen /></span>
                  <span className="snapshot-label">Total notes</span>
                  <strong>{notes.length}</strong>
                  <span className="snapshot-foot">In your library </span>
                </button>
                <button className="snapshot-card snapshot-blue" onClick={() => navigateTo("Saved")}>
                  <span className="snapshot-icon"><FiBookmark /></span>
                  <span className="snapshot-label">Saved notes</span>
                  <strong>{notes.filter((note) => note.saved).length}</strong>
                  <span className="snapshot-foot">Quick access </span>
                </button>
                <button className="snapshot-card snapshot-orange" onClick={() => navigateTo("Collections")}>
                  <span className="snapshot-icon"><FiGrid /></span>
                  <span className="snapshot-label">Collections</span>
                  <strong>{collections.length}</strong>
                  <span className="snapshot-foot">Organize topics </span>
                </button>
                <button className="snapshot-card snapshot-dark" onClick={() => navigateTo("Question Solver")}>
                  <span className="snapshot-icon"><FiFileText /></span>
                  <span className="snapshot-label">Need exam help?</span>
                  <strong className="snapshot-action-title">Solve a paper</strong>
                  <span className="snapshot-foot">Open Question Solver </span>
                </button>
              </div>
            </section>

            {/* Generator */}
            <section className="generator-card">
              <div className="section-heading">
                <div>
                  <div className="section-kicker">
                    START CREATING
                  </div>

                  <h3>Generate your study notes</h3>

                  <p>
                    One lecture at a time. A clearer understanding
                    every time.
                  </p>
                </div>

                <div className="step-count">
                  <span>01</span> / 02
                </div>
              </div>

              <div className="youtube-field-heading">
                <label className="field-label" htmlFor="youtube-video-url">
                  VIDEO LINK <span className="youtube-required-note">PASTE A PUBLIC VIDEO LINK</span>
                </label>
                <span className="youtube-field-step">01</span>
              </div>

              <div className={`url-input ${url.trim() ? "has-value" : ""}`}>
                <span className="youtube-icon" aria-hidden="true">
                  <FiYoutube />
                </span>

                <input
                  id="youtube-video-url"
                  type="url"
                  inputMode="url"
                  autoComplete="url"
                  spellCheck="false"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      if (!busy) generate();
                    }
                  }}
                  placeholder="Paste YouTube, Instagram, Vimeo or video URL..."
                  aria-label="Video URL"
                  aria-describedby="youtube-video-url-help"
                  disabled={busy}
                />

                <span className="input-hint"><FiCheckCircle /> Video link</span>
              </div>
              <p className="youtube-field-help" id="youtube-video-url-help">Paste a public video link from YouTube, Instagram, Vimeo or another supported platform. We’ll extract available captions or transcribe accessible audio into study notes.</p>

              <div className="transcript-toggle">
                <button
                  onClick={() => setShowTranscript(!showTranscript)}
                  disabled={busy}
                >
                  {showTranscript
                    ? "− Hide transcript"
                    : "+ Add transcript manually"}
                </button>

                <span>
                  Use this if captions aren't available
                </span>
              </div>

              <div className="generator-bottom generator-options-row">
                <div className="generator-option generator-mode-option">
                  <label className="field-label">NOTE STYLE</label>
                  <div className="mode-switch">
                    {[
                      ["detailed", "Detailed notes"],
                      ["revision", "Quick revision"],
                      ["interview", "Interview prep"]
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        className={mode === value ? "selected" : ""}
                        onClick={() => setMode(value)}
                        disabled={busy}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="generator-customization-field generator-option">
                  <span className="generator-control-label">EXPLANATION LEVEL</span>
                  <details className="generator-custom-dropdown">
                    <summary><span>{difficulty === "beginner" ? "Beginner-friendly" : difficulty === "intermediate" ? "Intermediate" : "Advanced / Technical"}</span><span className="generator-dropdown-chevron">⌄</span></summary>
                    <div className="generator-dropdown-menu">
                      {[
                        ["beginner", "Beginner-friendly", "Start with fundamentals and simple examples."],
                        ["intermediate", "Intermediate", "Build on core concepts with practical detail."],
                        ["advanced", "Advanced / Technical", "Go deeper into technical concepts."]
                      ].map(([value, label, hint]) => (
                        <button type="button" key={value} className={difficulty === value ? "active" : ""} onClick={(event) => { setDifficulty(value); event.currentTarget.closest("details").open = false; }} disabled={busy}>
                          <span className="generator-dropdown-option-copy"><strong>{label}</strong><small>{hint}</small></span>
                          {difficulty === value && <FiCheckCircle />}
                        </button>
                      ))}
                    </div>
                  </details>
                </div>

                <div className="generator-customization-field generator-option">
                  <span className="generator-control-label">OUTPUT STRUCTURE</span>
                  <details className="generator-custom-dropdown">
                    <summary><span>{outputStructure === "balanced" ? "Balanced notes" : outputStructure === "exam" ? "Exam preparation" : outputStructure === "stepwise" ? "Step-by-step learning" : "Key points only"}</span><span className="generator-dropdown-chevron">⌄</span></summary>
                    <div className="generator-dropdown-menu">
                      {[
                        ["balanced", "Balanced notes", "Concepts, examples and clear explanations."],
                        ["exam", "Exam preparation", "Definitions, key points and exam-focused answers."],
                        ["stepwise", "Step-by-step learning", "Learn topics in a logical sequence."],
                        ["quick", "Key points only", "A concise summary for quick revision."]
                      ].map(([value, label, hint]) => (
                        <button type="button" key={value} className={outputStructure === value ? "active" : ""} onClick={(event) => { setOutputStructure(value); event.currentTarget.closest("details").open = false; }} disabled={busy}>
                          <span className="generator-dropdown-option-copy"><strong>{label}</strong><small>{hint}</small></span>
                          {outputStructure === value && <FiCheckCircle />}
                        </button>
                      ))}
                    </div>
                  </details>
                </div>

                <div className="language-selector generator-option">
                  <label className="generator-control-label" htmlFor="notes-language">NOTES LANGUAGE</label>
                  <details className="generator-custom-dropdown">
                    <summary id="notes-language"><span>{language === "hindi" ? "Hindi (हिन्दी)" : language === "english" ? "English" : "Hinglish"}</span><span className="generator-dropdown-chevron">⌄</span></summary>
                    <div className="generator-dropdown-menu">
                      {[
                        ["hindi", "Hindi (हिन्दी)", "Notes in Hindi."],
                        ["english", "English", "Notes in English."],
                        ["hinglish", "Hinglish", "Hindi + English in Roman script."]
                      ].map(([value, label, hint]) => (
                        <button type="button" key={value} className={language === value ? "active" : ""} onClick={(event) => { setLanguage(value); event.currentTarget.closest("details").open = false; }} disabled={busy}>
                          <span className="generator-dropdown-option-copy"><strong>{label}</strong><small>{hint}</small></span>
                          {language === value && <FiCheckCircle />}
                        </button>
                      ))}
                    </div>
                  </details>
                </div>

                <button
                  className="generate-button generator-option-button"
                  onClick={generate}
                  disabled={busy}
                >
                  {busy ? (
                    <>
                      <span className="spinner-border spinner-border-sm" />
                      Creating...
                    </>
                  ) : (
                    <>
                      Generate notes 
                    </>
                  )}
                </button>
              </div>

              {busy && generationStatus && (
                <div
                  className="generation-status"
                  role="status"
                  aria-live="polite"
                >
                  <span className="spinner-border spinner-border-sm" />
                  {generationStatus}
                </div>
              )}

              {busy && (
                <div className="generation-loading-preview" aria-hidden="true">
                  <div className="skeleton-line skeleton-line-short" />
                  <div className="skeleton-line" />
                  <div className="skeleton-line skeleton-line-medium" />
                  <div className="skeleton-block" />
                </div>
              )}

              {error && (
                <div className="error-message" role="alert">
                  {error}
                </div>
              )}

              {showTranscript && (
                <div className="manual-transcript-panel">
                  <label className="field-label" htmlFor="manual-transcript">
                    PASTE TRANSCRIPT MANUALLY
                  </label>
                  <textarea
                    id="manual-transcript"
                    className="transcript-area"
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    placeholder="Paste the video transcript here..."
                    rows={5}
                    disabled={busy}
                  />
                  <small>Your transcript will be used instead of unavailable YouTube captions.</small>
                </div>
              )}

              {!busy && generationStatus && !error && (
                <div className="generation-status success-status">
                  <FiCheckCircle />
                  {generationStatus}
                </div>
              )}
            </section>

            {/* Generated Results */}
            {result && (
              <section className="result-card">
                <div className="result-toolbar">
                  <div>
                    <div className="section-kicker">
                      YOUR AI-GENERATED NOTES
                    </div>

                    <h3>Study notes are ready</h3>
                  </div>

                  <div className="d-flex gap-2">
                    <button
                      className="download-button"
                      onClick={downloadTxt}
                    >
                      <FiDownload /> Markdown
                    </button>

                    <button
                      className="download-button"
                      onClick={() => downloadPdf()}
                    >
                      <FiDownload /> PDF
                    </button>
                  </div>
                </div>

                {noteQuality && (
                  <section className="note-quality-panel" aria-label="Note structure quality check">
                    <div className="note-quality-heading">
                      <div>
                        <span className="section-kicker">QUICK CONTENT CHECK</span>
                        <h4>Note structure overview</h4>
                        <p>This checks organization and repetition, not factual accuracy.</p>
                      </div>
                      <div className="note-quality-score">
                        <strong>{noteQuality.score}%</strong>
                        <span>structure score</span>
                      </div>
                    </div>
                    <div className="note-quality-checks">
                      {noteQuality.checks.map((check) => (
                        <div className={`note-quality-check ${check.passed ? "is-passed" : "needs-attention"}`} key={check.label}>
                          <span className="note-quality-indicator">{check.passed ? "✓" : "!"}</span>
                          <span className="note-quality-copy"><strong>{check.label}</strong><small>{check.detail}</small></span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <article className="markdown-output">
                  <MarkdownWithDiagrams>{result}</MarkdownWithDiagrams>
                </article>
              </section>
            )}

            {/* Smart Dashboard */}
            <section className="smart-dashboard" aria-label="Smart learning dashboard">
              <div className="dashboard-section-heading">
                <div>
                  <div className="section-kicker">YOUR PROGRESS, MADE VISIBLE</div>
                  <h3>Learning activity</h3>
                  <p>A simple view of the notes you have created this week.</p>
                </div>
                <span className="dashboard-period"><FiClock /> LAST 7 DAYS</span>
              </div>

              <div className="dashboard-overview-grid">
                <article className="activity-card">
                  <div className="activity-card-top">
                    <div>
                      <span className="dashboard-label">NOTE CREATION ACTIVITY</span>
                      <strong>{weeklyNoteCount}</strong>
                      <small>{weeklyNoteCount === 1 ? "note created this week" : "notes created this week"}</small>
                    </div>
                    <span className="activity-icon"><FiZap /></span>
                  </div>
                  {weeklyNoteCount > 0 ? (
                    <div className="activity-chart-wrap">
                      <svg className="activity-chart" viewBox="0 0 700 145" role="img" aria-label="Notes created per day over the last seven days">
                      <defs>
                        <linearGradient id="activityArea" x1="0" x2="0" y1="0" y2="1">
                          <stop offset="0%" stopColor="#7969e8" stopOpacity=".24" />
                          <stop offset="100%" stopColor="#7969e8" stopOpacity="0" />
                        </linearGradient>
                      </defs>
                      {[30, 68, 106].map((y) => <line key={y} x1="35" x2="665" y1={y} y2={y} className="activity-gridline" />)}
                      <polygon points={`35,106 ${chartPoints} 665,106`} fill="url(#activityArea)" />
                      <polyline points={chartPoints} className="activity-line" />
                      {weeklyActivity.map((day, index) => {
                        const x = 35 + index * 105;
                        const y = 106 - (day.count / chartMax) * 76;
                        return <g key={day.date}>
                          <circle cx={x} cy={y} r="5" className="activity-point" />
                          <text x={x} y="135" textAnchor="middle" className="activity-axis-label">{day.label}</text>
                        </g>;
                      })}
                      </svg>
                    </div>
                  ) : (
                    <div className="dashboard-empty activity-empty">Your note activity will appear here after you generate your first notes.</div>
                  )}
                  {weeklyNoteCount > 0 && (
                    <div className="activity-legend"><span /> Notes generated <span className="activity-chart-note">Daily totals</span></div>
                  )}
                </article>

                <article className="weekly-stats-card">
                  <div className="dashboard-label">YOUR WEEKLY STATS</div>
                  <div className="weekly-stat">
                    <span className="weekly-stat-icon purple"><FiFileText /></span>
                    <div><strong>{weeklyNoteCount}</strong><small>Notes created</small></div>
                  </div>
                  <div className="weekly-stat">
                    <span className="weekly-stat-icon blue"><FiZap /></span>
                    <div><strong>{activeStudyDays}<span>/7</span></strong><small>Active study days</small></div>
                  </div>
                  <div className="weekly-stat">
                    <span className="weekly-stat-icon orange"><FiBookmark /></span>
                    <div><strong>{notes.filter((note) => note.saved && String(note.content || "").trim() && !String(note.id || "").startsWith("starter-")).length}</strong><small>Saved for revision</small></div>
                  </div>
                  <p className="weekly-stats-foot">Keep showing up. Small sessions add up.</p>
                </article>
              </div>

              <div className="dashboard-lower-grid">
                <article className="continue-learning-card">
                  <div className="dashboard-card-heading">
                    <div><div className="section-kicker">PICK UP WHERE YOU LEFT OFF</div><h3>Continue learning</h3></div>
                    <span className="continue-badge"><FiZap /> RESUME</span>
                  </div>
                  {continueNote ? (
                    <div className="continue-note">
                      <span className={`continue-note-icon ${continueNote.color || "violet"}`}><FiBookOpen /></span>
                      <div className="continue-note-copy">
                        <small>{continueNote.subject || "Study notes"}</small>
                        <strong>{continueNote.title}</strong>
                        <span>{continueNote.date || "Recently added"} · {continueNote.tag || "Personal notes"}</span>
                      </div>
                      <button type="button" onClick={() => setPreviewNote(continueNote)}>Continue </button>
                    </div>
                  ) : (
                    <div className="dashboard-empty">Your next learning session starts with your first set of notes.</div>
                  )}
                </article>

                <article className="recently-generated-card">
                  <div className="dashboard-card-heading">
                    <div><div className="section-kicker">FRESH FROM YOUR WORKSPACE</div><h3>Recently generated</h3></div>
                    <button className="dashboard-view-all" type="button" onClick={() => navigateTo("My notes")}>View all </button>
                  </div>
                  {recentDashboardNotes.length ? (
                    <div className="dashboard-recent-list">
                      {recentDashboardNotes.map((note) => (
                        <button type="button" className="dashboard-recent-item" key={note.id} onClick={() => setPreviewNote(note)}>
                          <span className={`dashboard-recent-icon ${note.color || "violet"}`}><FiFileText /></span>
                          <span className="dashboard-recent-copy"><strong>{note.title}</strong><small>{note.subject || "Study notes"} · {note.date || "Recently added"}</small></span>
                          
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="dashboard-empty">Generated notes will appear here.</div>
                  )}
                </article>
              </div>
            </section>
          </>
        )}

        {/* SOURCE TOOLS PAGE */}
        {active === "Source Tools" && (
          <section className="page-section source-tools-page">
            <div className="section-heading">
              <div>
                <div className="section-kicker">IMPORT & EXTRACT</div>
                <h3>Source tools</h3>
                <p>Import audio, analyze video frames, or extract text from PDF and PowerPoint files.</p>
              </div>
            </div>

            <div style={{ display: "grid", gap: "16px" }}>
              <div className="manual-transcript-panel audio-transcription-panel">
                <label className="field-label" htmlFor="audio-source">AUDIO FILE FALLBACK</label>
                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <input
                    id="audio-source"
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg"
                    className="form-control"
                    onChange={(event) => { setAudioFile(event.target.files?.[0] || null); setAudioStatus(""); }}
                    disabled={busy || audioBusy}
                  />
                  <button type="button" className="btn btn-outline-primary" onClick={transcribeAudio} disabled={!audioFile || busy || audioBusy}>
                    {audioBusy ? "Transcribing..." : "Transcribe audio"}
                  </button>
                  <button type="button" className="btn btn-primary" onClick={() => processLongMedia(audioFile, "audio")} disabled={!audioFile || busy || audioBusy || longMediaBusy}>
                    {longMediaBusy ? "Processing..." : "Local audio · up to 30 MB"}
                  </button>
                </div>
                <small>Quick transcription supports small files (up to 2.8 MB). Use Local audio for CPU-based Whisper transcription on your own PC. No API key or cloud worker required.</small>
                {audioStatus && <small className="d-block mt-2" role="status">{audioStatus}</small>}
                {longMediaBusy && audioFile && <div className="progress mt-2" role="progressbar" aria-valuenow={longMediaProgress} aria-valuemin="0" aria-valuemax="100"><div className="progress-bar" style={{ width: longMediaProgress + "%" }}>{Math.round(longMediaProgress)}%</div></div>}
                {longMediaStatus && <small className="d-block mt-2" role="status">{longMediaStatus}</small>}
              </div>

              <div className="manual-transcript-panel video-frame-panel">
                <label className="field-label" htmlFor="video-source">VIDEO FRAME ANALYSIS / OCR</label>
                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <input
                    id="video-source"
                    type="file"
                    accept="video/*,.mp4,.webm,.mov"
                    className="form-control"
                    onChange={(event) => { setVideoFile(event.target.files?.[0] || null); setVisualStatus(""); }}
                    disabled={busy || visualBusy}
                  />
                  <button type="button" className="btn btn-outline-primary" onClick={analyzeVideoFrames} disabled={!videoFile || busy || visualBusy}>
                    {visualBusy ? "Analyzing..." : "Analyze video frames"}
                  </button>
                  <button type="button" className="btn btn-primary" onClick={() => processLongMedia(videoFile, "video")} disabled={!videoFile || busy || visualBusy || longMediaBusy}>
                    {longMediaBusy ? "Processing..." : "Local video OCR · 1 FPS"}
                  </button>
                </div>
                <small>Quick analysis samples up to 6 frames. Local full video OCR processes up to 5 hours at one frame per second on your PC. Start the free local worker first; no cloud account or API key is used.</small>
                {visualStatus && <small className="d-block mt-2" role="status">{visualStatus}</small>}
                {longMediaBusy && videoFile && <div className="progress mt-2" role="progressbar" aria-valuenow={longMediaProgress} aria-valuemin="0" aria-valuemax="100"><div className="progress-bar" style={{ width: longMediaProgress + "%" }}>{Math.round(longMediaProgress)}%</div></div>}
                {longMediaStatus && <small className="d-block mt-2" role="status">{longMediaStatus}</small>}
              </div>

              <div className="manual-transcript-panel document-source-panel">
                <label className="field-label" htmlFor="study-document-source">PDF / POWERPOINT SOURCE</label>
                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <input id="study-document-source" type="file" accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation" className="form-control"
                    onChange={(event) => { setDocumentFile(event.target.files?.[0] || null); setDocumentStatus(""); }} disabled={busy || documentBusy} />
                  <button type="button" className="btn btn-outline-primary" onClick={extractStudyDocument} disabled={!documentFile || busy || documentBusy}>
                    {documentBusy ? "Extracting..." : "Extract document"}
                  </button>
                </div>
                <small>Extracts selectable PDF text and PowerPoint slide text. Scanned PDF pages use Vision AI OCR (up to 6 pages). Maximum file size: 20 MB.</small>
                {documentStatus && <small className="d-block mt-2" role="status">{documentStatus}</small>}
              </div>
            </div>
          </section>
        )}

        {/* MY NOTES PAGE */}
        {active === "My notes" && (
          <section className="notes-section page-section">
            <div className="section-heading notes-heading">
              <div>
                <div className="section-kicker">
                  {pageInfo["My notes"].kicker}
                </div>

                <h3>{pageInfo["My notes"].title}</h3>
                <p>{pageInfo["My notes"].description}</p>
              </div>

              <button
                className="text-link"
                onClick={() => navigateTo("Overview")}
              >
                Create new notes 
              </button>
            </div>

            <div className="library-toolbar">
              <div className="library-result-count">
                <strong>{filtered.length}</strong>
                <span>{filtered.length === 1 ? "note" : "notes"} in your library</span>
              </div>

              <div className="library-controls">
                <label className="library-filter"><span>Sort by</span><StyledSelect value={noteSort} onChange={(e) => setNoteSort(e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="title">Title A–Z</option></StyledSelect></label>
                {(search || subjectFilter !== "All" || selectedCollection !== "All") && (
                  <button
                    type="button"
                    className="library-clear-filters"
                    onClick={() => {
                      setSearch("");
                      setSubjectFilter("All");
                      setSelectedCollection("All");
                    }}
                  >
                    Clear filters
                  </button>
                )}
                <label className="library-filter">
                  <span>Subject</span>
                  <StyledSelect value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)}>
                    <option value="All">All subjects</option>
                    {[...new Set(notes.map((note) => note.subject).filter(Boolean))].sort().map((subject) => (
                      <option key={subject} value={subject}>{subject}</option>
                    ))}
                  </StyledSelect>
                </label>

                <label className="library-filter">
                  <span>Collection</span>
                  <StyledSelect value={selectedCollection} onChange={(e) => setSelectedCollection(e.target.value)}>
                    <option value="All">All collections</option>
                    <option value="Uncategorized">Uncategorized</option>
                    {collections.map((collection) => (
                      <option key={collection.id} value={collection.name}>{collection.name}</option>
                    ))}
                  </StyledSelect>
                </label>

                <div className="library-view-toggle" role="group" aria-label="Note layout">
                  <button type="button" className={noteView === "grid" ? "active" : ""} onClick={() => setNoteView("grid")} aria-pressed={noteView === "grid"}>Grid</button>
                  <button type="button" className={noteView === "list" ? "active" : ""} onClick={() => setNoteView("list")} aria-pressed={noteView === "list"}>List</button>
                </div>
              </div>
            </div>

            {filtered.length > 0 && <div className="library-bulk-bar">
              <label><input type="checkbox" checked={filtered.length > 0 && filtered.every((note) => selectedNoteIds.includes(note.id))} onChange={(e) => setSelectedNoteIds(e.target.checked ? filtered.map((note) => note.id) : [])} /> Select all visible</label>
              <span>{selectedNoteIds.length} selected</span>
              {selectedNoteIds.length > 0 && <>
                <StyledSelect aria-label="Move selected notes to collection" defaultValue="" onChange={(e) => { if (e.target.value) bulkMoveNotes(e.target.value); }}><option value="" disabled>Move to collection…</option><option value="Uncategorized">Uncategorized</option>{collections.map((collection) => <option key={collection.id} value={collection.name}>{collection.name}</option>)}</StyledSelect>
                <button type="button" onClick={bulkToggleSaved}>Save / unsave</button>
                <button type="button" className="bulk-delete-button" onClick={bulkDeleteNotes}>Delete selected</button>
                <button type="button" onClick={() => setSelectedNoteIds([])}>Clear selection</button>
              </>}
            </div>}
            <div className={`notes-grid ${noteView === "list" ? "notes-list-view" : ""}`}>
              {filtered.map(renderNoteCard)}
            </div>

            {filtered.length === 0 && (
              <div className="library-empty-state">
                <div className="library-empty-icon"><FiBookOpen /></div>
                <h4>{search || subjectFilter !== "All" || selectedCollection !== "All" ? "No notes found" : "Your library is ready for its first note"}</h4>
                <p>{search || subjectFilter !== "All" || selectedCollection !== "All" ? "Try a different search or clear the active filters to see more notes." : "Turn a lecture into clear, organized study notes. Your saved notes will appear here."}</p>
                {search || subjectFilter !== "All" || selectedCollection !== "All" ? (
                  <button type="button" onClick={() => { setSearch(""); setSubjectFilter("All"); setSelectedCollection("All"); }}>Clear all filters</button>
                ) : (
                  <button type="button" onClick={() => navigateTo("Overview")}>Create your first notes </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* RECENT PAGE */}
        {active === "Recent" && (
          <section className="notes-section page-section">
            <div className="section-heading notes-heading">
              <div>
                <div className="section-kicker">
                  {pageInfo.Recent.kicker}
                </div>

                <h3>{pageInfo.Recent.title}</h3>
                <p>{pageInfo.Recent.description}</p>
              </div>

              <button
                className="text-link"
                onClick={() => navigateTo("My notes")}
              >
                All notes 
              </button>
            </div>

            <div className="notes-grid">
              {filtered.map(renderNoteCard)}
            </div>

            {filtered.length === 0 && (
              <div className="empty-state">
                {search
                  ? "No matching notes found."
                  : "No recent notes available."}
              </div>
            )}
          </section>
        )}

        {/* SAVED PAGE */}
        {active === "Saved" && (
          <section className="notes-section page-section">
            <div className="section-heading notes-heading">
              <div>
                <div className="section-kicker">
                  {pageInfo.Saved.kicker}
                </div>

                <h3>{pageInfo.Saved.title}</h3>
                <p>{pageInfo.Saved.description}</p>
              </div>

              <span className="date-pill">
                <FiBookmark />
                {notes.filter((note) => note.saved).length} saved
              </span>
            </div>

            <div className="notes-grid">
              {filtered.map(renderNoteCard)}
            </div>

            {filtered.length === 0 && (
              <div className="empty-state">
                {search
                  ? "No matching saved notes found."
                  : "No saved notes yet. Bookmark a note to find it here."}
              </div>
            )}
          </section>
        )}

        {/* COLLECTIONS PAGE */}
        {active === "Collections" && (
          <section className="notes-section page-section">
            <div className="section-heading">
              <div>
                <div className="section-kicker">
                  ORGANIZE YOUR LEARNING
                </div>

                <h3>Your collections</h3>
                <p>Group related study notes in one place.</p>
              </div>
            </div>

            {/* Create Collection */}
            <form
              className="collection-create"
              onSubmit={(e) => {
                e.preventDefault();

                const name = newCollectionName.trim();

                if (!name) return;

                const alreadyExists = collections.some(
                  (collection) =>
                    collection.name.toLowerCase() === name.toLowerCase()
                );

                if (alreadyExists) {
                  alert("This collection already exists.");
                  return;
                }

                setCollections((previous) => [
                  ...previous,
                  {
                    id: Date.now(),
                    name,
                    color: "violet",
                    parentId: newCollectionParentId === "root" ? null : Number(newCollectionParentId)
                  }
                ]);

                setNewCollectionName("");
                setNewCollectionParentId("root");
              }}
            >
              <input
                type="text"
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                placeholder="Enter collection name..."
                maxLength={40}
              />
              <StyledSelect aria-label="Parent collection" value={newCollectionParentId} onChange={(e) => setNewCollectionParentId(e.target.value)}>
                <option value="root">Top-level collection</option>
                {collections.filter((collection) => !collection.parentId).map((collection) => (
                  <option key={collection.id} value={String(collection.id)}>Inside {collection.name}</option>
                ))}
              </StyledSelect>

              <button
                type="submit"
                disabled={!newCollectionName.trim()}
              >
                + Create collection
              </button>
            </form>

            {/* Collection Filters */}
            <div className="collection-grid">
              <button
                className={`collection-card ${
                  selectedCollection === "All" ? "selected" : ""
                }`}
                onClick={() => setSelectedCollection("All")}
              >
                <div className="collection-card-icon violet">
                  <FiGrid />
                </div>

                <strong>All notes</strong>
                <span>{notes.length} notes</span>
              </button>

              <button
                className={`collection-card ${
                  selectedCollection === "Uncategorized"
                    ? "selected"
                    : ""
                }`}
                onClick={() => setSelectedCollection("Uncategorized")}
              >
                <div className="collection-card-icon orange">
                  <FiFileText />
                </div>

                <strong>Uncategorized</strong>

                <span>
                  {
                    notes.filter(
                      (note) => note.collection === "Uncategorized"
                    ).length
                  } notes
                </span>
              </button>

              {collections.map((collection) => (
                <div
                  className={`collection-card ${
                    selectedCollection === collection.name
                      ? "selected"
                      : ""
                  } ${collection.parentId ? "collection-card-child" : ""}`}
                  key={collection.id}
                >
                  <button
                    className="collection-select"
                    onClick={() =>
                      setSelectedCollection(collection.name)
                    }
                  >
                    <div
                      className={`collection-card-icon ${collection.color}`}
                    >
                      <FiBookmark />
                    </div>

                    <strong>{collection.name}</strong>
                    {collection.parentId && <small className="collection-parent-label">{collections.find((item) => item.id === collection.parentId)?.name || "Subcollection"}</small>}

                    <span>
                      {
                        notes.filter(
                          (note) => note.collection === collection.name
                        ).length
                      } notes
                    </span>
                  </button>

                  <button
                    className="collection-delete"
                    title={`Delete ${collection.name}`}
                    aria-label={`Delete ${collection.name}`}
                    onClick={() => {
                      const confirmed = window.confirm(
                        `Delete "${collection.name}"? Its notes will move to Uncategorized.`
                      );

                      if (!confirmed) return;

                      setNotes((previous) =>
                        previous.map((note) =>
                          note.collection === collection.name
                            ? {
                                ...note,
                                collection: "Uncategorized"
                              }
                            : note
                        )
                      );

                      setCollections((previous) => previous
                        .filter((item) => item.id !== collection.id)
                        .map((item) => item.parentId === collection.id ? { ...item, parentId: null } : item)
                      );

                      if (selectedCollection === collection.name) {
                        setSelectedCollection("All");
                      }
                    }}
                  >
                    <FiX />
                  </button>
                </div>
              ))}
            </div>

            {/* Selected Collection Notes */}
            <div className="section-heading notes-heading">
              <div>
                <div className="section-kicker">
                  {selectedCollection === "All"
                    ? "YOUR COMPLETE LIBRARY"
                    : `COLLECTION · ${selectedCollection.toUpperCase()}`}
                </div>

                <h3>
                  {selectedCollection === "All"
                    ? "All notes"
                    : selectedCollection}
                </h3>

                <p>
                  Browse and manage notes in this collection.
                </p>
              </div>
            </div>

            <div className="notes-grid">
              {filtered.map(renderNoteCard)}
            </div>

            {filtered.length === 0 && (
              <div className="empty-state">
                {search
                  ? "No matching notes found."
                  : "No notes in this collection yet."}
              </div>
            )}
          </section>
        )}

        {/* STUDY PLANNER PAGE */}
        {active === "Study Planner" && (() => {
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
          const activePlans = studyPlans.filter((plan) => !plan.completed);
          const completedPlans = studyPlans.filter((plan) => plan.completed);
          const totalMinutes = activePlans.reduce((sum, plan) => sum + Number(plan.minutes || 0), 0);
          const completedCount = completedPlans.length;
          const dueRevisionCount = activePlans.filter((plan) => !plan.nextReviewAt || plan.nextReviewAt <= todayKey).length;
          const weakTopics = activePlans.filter((plan) => Number(plan.confidence || 3) <= 2 || plan.deadline < todayKey).sort((x, y) => Number(x.confidence || 3) - Number(y.confidence || 3));
          const quizPerformance = summarizeQuizPerformance(quizAttempts);
          const weakQuizTopics = quizPerformance.filter((item) => item.accuracy < 70 || item.missedQuestionCount >= 2);
          const progress = studyPlans.length ? Math.round(completedCount / studyPlans.length * 100) : 0;
          const sortedPlans = [...studyPlans].sort((x, y) => x.deadline.localeCompare(y.deadline));
          const daysLeft = (deadline) => Math.max(1, Math.ceil((new Date(deadline + "T00:00:00") - today) / 86400000) + 1);
          return (
            <section className="planner-page page-section">
              <div className="section-heading planner-heading">
                <div><div className="section-kicker">PLAN · PRACTISE · REVISE</div><h3>Your study planner</h3><p>Set learning deadlines, daily targets and track your revision progress.</p></div>
                <div className="planner-goal-control"><FiTarget /><label htmlFor="daily-study-goal">Daily goal</label><input id="daily-study-goal" type="number" min="10" max="600" step="5" value={dailyStudyGoal} onChange={(event) => setDailyStudyGoal(Math.min(600, Math.max(10, Number(event.target.value) || 10)))} /><span>min</span></div>
              </div>

              <div className="planner-stats">
                <article><span className="planner-stat-icon"><FiCalendar /></span><strong>{activePlans.length}</strong><small>Active goals</small></article>
                <article><span className="planner-stat-icon"><FiClock /></span><strong>{totalMinutes}</strong><small>Minutes planned</small></article>
                <article><span className="planner-stat-icon"><FiCheckCircle /></span><strong>{completedCount}</strong><small>Completed goals</small></article>
                <article><span className="planner-stat-icon"><FiTarget /></span><strong>{progress}%</strong><small>Overall progress</small></article>
                <article><span className="planner-stat-icon"><FiCalendar /></span><strong>{dueRevisionCount}</strong><small>Revisions due</small></article>
              </div>


              <section className="quiz-performance-panel">
                <div className="quiz-performance-heading"><div><div className="section-kicker">PRACTICE · MEASURE · IMPROVE</div><h4>Quiz performance tracker</h4><p>Generate AI-graded practice quizzes or log scores manually. Results stay in this browser.</p></div><span>{quizAttempts.length} attempt{quizAttempts.length === 1 ? "" : "s"}</span></div>
                <form className="quiz-generator-form" onSubmit={generatePracticeQuiz}>
                  <div className="quiz-generator-controls">
                    <label>Generate a real practice quiz
                      <input value={quizTopic} onChange={(event) => setQuizTopic(event.target.value)} placeholder="e.g. JavaScript Closures, DSA Arrays" maxLength={120} required />
                    </label>
                    <label>Difficulty
                      <StyledSelect value={quizDifficulty} onChange={(event) => setQuizDifficulty(event.target.value)}>
                        <option value="beginner">Beginner</option>
                        <option value="intermediate">Intermediate</option>
                        <option value="advanced">Advanced</option>
                      </StyledSelect>
                    </label>
                    <button type="submit" disabled={quizGenerating || quizTopic.trim().length < 2}>
                      {quizGenerating ? "Generating quiz..." : "Generate 5-question quiz"} <FiZap />
                    </button>
                  </div>
                  <p className="quiz-generator-note">AI creates five MCQs with one correct answer each. Your score is checked automatically and added to Weak Topics.</p>
                  {quizGenerationError && <p className="quiz-generator-error" role="alert">{quizGenerationError}</p>}
                </form>
                {generatedQuiz && (
                  <section className="generated-quiz" aria-label="Generated practice quiz">
                    <div className="generated-quiz-heading">
                      <div><strong>{generatedQuiz.topic} · {generatedQuiz.difficulty}</strong><span>{quizSubmitted ? "Results and explanations" : "Choose one answer for every question"}</span></div>
                      {quizSubmitted && <b>{gradeQuiz(generatedQuiz.questions, quizSelections).correct}/{generatedQuiz.questions.length} correct · {gradeQuiz(generatedQuiz.questions, quizSelections).accuracy}%</b>}
                    </div>
                    <form onSubmit={submitGeneratedQuiz}>
                      {generatedQuiz.questions.map((question, index) => {
                        const selected = quizSelections[question.id];
                        return <fieldset className="generated-quiz-question" key={question.id}>
                          <legend><span>Q{index + 1}</span> {question.question}</legend>
                          <div className="generated-quiz-options">
                            {question.options.map((option, optionIndex) => {
                              const isCorrect = optionIndex === question.correctIndex;
                              const isSelected = selected === optionIndex;
                              const resultClass = quizSubmitted && isCorrect ? "is-correct" : quizSubmitted && isSelected && !isCorrect ? "is-wrong" : "";
                              return <label className={resultClass} key={optionIndex}>
                                <input type="radio" name={question.id} value={optionIndex} checked={isSelected || false} disabled={quizSubmitted} onChange={() => setQuizSelections((previous) => ({ ...previous, [question.id]: optionIndex }))} />
                                <span>{String.fromCharCode(65 + optionIndex)}.</span>{option}
                                {quizSubmitted && isCorrect && <FiCheckCircle />}
                              </label>;
                            })}
                          </div>
                          {quizSubmitted && <p className="generated-quiz-explanation"><strong>{selected === question.correctIndex ? "Correct." : selected === undefined ? "Not answered." : "Incorrect."}</strong> {question.explanation}</p>}
                        </fieldset>;
                      })}
                      {!quizSubmitted ? <button className="generated-quiz-submit" type="submit" disabled={Object.keys(quizSelections).length !== generatedQuiz.questions.length}>Submit answers & check score</button> : <button className="generated-quiz-submit" type="button" onClick={resetGeneratedQuiz}>Generate another quiz</button>}
                    </form>
                  </section>
                )}
                <form className="quiz-performance-form" onSubmit={(event) => {
                  event.preventDefault();
                  const topic = quizResultTopic.trim(), total = Number(quizTotal), correct = Number(quizCorrect);
                  if (!topic || !Number.isInteger(total) || total < 1 || total > 500 || !Number.isInteger(correct) || correct < 0 || correct > total) return;
                  const missedQuestions = quizMissed.split(",").map((value) => value.trim()).filter(Boolean).slice(0, 500);
                  setQuizAttempts((previous) => [{ id: Date.now(), topic, total, correct, missedQuestions, createdAt: Date.now() }, ...previous]);
                  setQuizResultTopic(""); setQuizMissed(""); setQuizTotal("10"); setQuizCorrect("7");
                }}>
                  <label>Topic<input value={quizResultTopic} onChange={(event) => setQuizResultTopic(event.target.value)} placeholder="e.g. JavaScript Closures" maxLength={100} required /></label>
                  <label>Total questions<input type="number" min="1" max="500" value={quizTotal} onChange={(event) => setQuizTotal(event.target.value)} required /></label>
                  <label>Correct answers<input type="number" min="0" max={quizTotal || 500} value={quizCorrect} onChange={(event) => setQuizCorrect(event.target.value)} required /></label>
                  <label className="quiz-missed-field">Missed question numbers (comma-separated)<input value={quizMissed} onChange={(event) => setQuizMissed(event.target.value)} placeholder="e.g. Q2, Q5, Q8" maxLength={500} /></label>
                  <button type="submit" disabled={!quizResultTopic.trim() || Number(quizTotal) < 1 || Number(quizCorrect) < 0 || Number(quizCorrect) > Number(quizTotal)}>Save quiz result </button>
                </form>
                {quizPerformance.length ? <div className="quiz-performance-list">{quizPerformance.map((item) => <article key={item.topic}><div><strong>{item.topic}</strong><small>{item.attempts} attempt(s) · {item.correct}/{item.total} correct · Missed: {item.missedQuestions.length ? [...new Set(item.missedQuestions)].slice(0, 8).join(", ") : "none logged"}</small></div><span className={item.accuracy < 70 ? "is-low" : "is-good"}>{item.accuracy}%</span></article>)}</div> : <div className="quiz-performance-empty">No quiz results yet. Add your first topic score to start tracking accuracy.</div>}
              </section>

              <div className="planner-layout">
                <form className="planner-create-card" onSubmit={(event) => {
                  event.preventDefault();
                  const title = plannerTitle.trim();
                  if (!title || !plannerDeadline || !plannerMinutes) return;
                  setStudyPlans((previous) => [...previous, { id: Date.now(), title, deadline: plannerDeadline, minutes: Number(plannerMinutes), completed: false, createdAt: Date.now(), nextReviewAt: todayKey, reviewCount: 0, reviewIntervalIndex: -1, confidence: 3 }]);
                  setPlannerTitle(""); setPlannerDeadline(""); setPlannerMinutes("30");
                }}>
                  <div className="planner-card-heading"><span><FiCalendar /></span><div><h4>Create a study goal</h4><p>Break your preparation into trackable goals.</p></div></div>
                  <label htmlFor="planner-title">Topic or learning goal</label>
                  <input id="planner-title" value={plannerTitle} onChange={(event) => setPlannerTitle(event.target.value)} placeholder="e.g. Revise React Hooks" maxLength={100} required />
                  <label htmlFor="planner-deadline">Target completion date</label>
                  <input id="planner-deadline" type="date" min={todayKey} value={plannerDeadline} onChange={(event) => setPlannerDeadline(event.target.value)} required />
                  <label htmlFor="planner-minutes">Estimated study time (minutes)</label>
                  <input id="planner-minutes" type="number" min="5" max="10000" step="5" value={plannerMinutes} onChange={(event) => setPlannerMinutes(event.target.value)} required />
                  <button type="submit" disabled={!plannerTitle.trim() || !plannerDeadline || Number(plannerMinutes) < 5}>Add to my plan </button>
                  <p className="planner-form-note">Your plan is saved in this browser. Daily time estimates are based on the remaining days until each deadline.</p>
                </form>

                <div className="planner-list-card">
                  <div className="planner-list-heading"><div><h4>My study roadmap</h4><p>{activePlans.length} active · {completedCount} completed</p></div><span className="planner-progress-pill">{progress}% done</span></div>
                  <div className="planner-revision-banner"><FiTarget /><span><strong>{dueRevisionCount} revision{dueRevisionCount === 1 ? "" : "s"} due</strong> · Review topics regularly to strengthen recall.</span></div>
                  <div className="planner-progress-track"><span style={{ width: progress + "%" }} /></div>
                  {sortedPlans.length ? <div className="planner-task-list">
                    {sortedPlans.map((plan) => {
                      const remainingDays = daysLeft(plan.deadline);
                      const dailyMinutes = Math.ceil(Number(plan.minutes || 0) / remainingDays);
                      const overdue = !plan.completed && plan.deadline < todayKey;
                      return <article className={`planner-task ${plan.completed ? "is-complete" : ""} ${overdue ? "is-overdue" : ""}`} key={plan.id}>
                        <label className="planner-task-check"><input type="checkbox" checked={Boolean(plan.completed)} onChange={() => setStudyPlans((previous) => previous.map((item) => item.id === plan.id ? { ...item, completed: !item.completed, completedAt: !item.completed ? Date.now() : null } : item))} /><span /></label>
                        <div className="planner-task-copy"><strong>{plan.title}</strong><div><span><FiCalendar /> {new Date(plan.deadline + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span><span><FiClock /> {plan.minutes} min total</span>{!plan.completed && <span className="planner-daily-estimate">~{dailyMinutes} min/day</span>}{!plan.completed && <span className="planner-review-status">{!plan.nextReviewAt || plan.nextReviewAt <= todayKey ? "Revision due" : `Next review: ${new Date(plan.nextReviewAt + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" })}`}</span>}{overdue && <em>Deadline passed</em>}</div><label className="planner-confidence-control">Confidence <StyledSelect aria-label={`Confidence for ${plan.title}`} value={plan.confidence || 3} onChange={(event) => setStudyPlans((previous) => previous.map((item) => item.id === plan.id ? { ...item, confidence: Number(event.target.value) } : item))}><option value="1">1 · Low</option><option value="2">2 · Needs work</option><option value="3">3 · Average</option><option value="4">4 · Good</option><option value="5">5 · Strong</option></StyledSelect></label>{!plan.completed && (!plan.nextReviewAt || plan.nextReviewAt <= todayKey) && <button type="button" className="planner-review-button" onClick={() => setStudyPlans((previous) => previous.map((item) => { if (item.id !== plan.id) return item; const intervals = [1, 3, 7, 14, 30]; const currentIndex = Number.isFinite(Number(item.reviewIntervalIndex)) ? Number(item.reviewIntervalIndex) : -1; const nextIndex = Math.min(currentIndex + 1, intervals.length - 1); const nextDate = new Date(); nextDate.setHours(0, 0, 0, 0); nextDate.setDate(nextDate.getDate() + intervals[nextIndex]); const nextKey = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, "0")}-${String(nextDate.getDate()).padStart(2, "0")}`; return { ...item, reviewCount: Number(item.reviewCount || 0) + 1, reviewIntervalIndex: nextIndex, nextReviewAt: nextKey, lastReviewedAt: Date.now() }; }))}>Reviewed</button>}</div>
                        <button type="button" className="planner-delete" aria-label={`Delete ${plan.title}`} onClick={() => setStudyPlans((previous) => previous.filter((item) => item.id !== plan.id))}><FiX /></button>
                      </article>;
                    })}
                  </div> : <div className="planner-empty"><FiCalendar /><strong>Your roadmap starts here</strong><p>Add a topic and deadline to build your first study goal.</p></div>}
                </div>
              </div>
              <section className="weak-topic-panel">
                <div className="weak-topic-heading"><div><div className="section-kicker">PERSONALIZED FOCUS</div><h4>Topics that need attention</h4><p>Combines confidence, deadlines, quiz accuracy and missed question patterns. Accuracy below 70% is flagged for revision.</p></div><span>{weakTopics.length + weakQuizTopics.length} to revisit</span></div>
                {(weakTopics.length || weakQuizTopics.length) ? <div className="weak-topic-list">
                  {weakTopics.map((plan) => <article key={"plan-" + plan.id}><div className="weak-topic-indicator"><FiTarget /></div><div><strong>{plan.title}</strong><small>{plan.deadline < todayKey ? "Deadline passed" : "Low confidence · " + (plan.confidence || 3) + "/5"} · {plan.reviewCount || 0} revision(s) logged</small></div><button type="button" onClick={() => setStudyPlans((previous) => previous.map((item) => item.id === plan.id ? { ...item, nextReviewAt: todayKey } : item))}>Revise now</button></article>)}
                  {weakQuizTopics.map((item) => <article key={"quiz-" + item.topic}><div className="weak-topic-indicator"><FiTarget /></div><div><strong>{item.topic}</strong><small>Quiz accuracy {item.accuracy}% · Missed: {item.missedQuestions.length ? [...new Set(item.missedQuestions)].slice(0, 8).join(", ") : "not listed"} · {item.attempts} attempt(s)</small></div><button type="button" onClick={() => navigateTo("Question Solver")}>Practise now</button></article>)}
                </div> : <div className="weak-topic-empty"><FiCheckCircle /><span>No weak topics detected from your current ratings or quiz results. Keep logging practice honestly.</span></div>}
              </section>
              <div className="planner-tip"><FiZap /><p><strong>Planning tip</strong> Set realistic daily targets. The estimated minutes per day divide each goal's study time across the remaining days; adjust your daily goal as your schedule changes.</p></div>
            </section>
          );
        })()}

        {/* AI DIAGRAM STUDIO PAGE */}
        {active === "AI Diagrams" && (
          <section className="question-solver-page diagram-studio-page">
            <div className="question-page-heading">
              <div>
                <div className="section-kicker">VISUAL LEARNING WORKSPACE</div>
                <h1>AI Diagrams &amp; Illustrations</h1>
                <p>Turn a topic, workflow or technical concept into a clear, editable diagram.</p>
              </div>
              <div className="question-page-badge"><FiGitBranch /> MERMAID-POWERED VISUALS</div>
            </div>

            <div className="question-workspace-card">
              <div className="question-card-heading">
                <div className="question-card-icon"><FiGitBranch /></div>
                <div>
                  <h2>Create a diagram</h2>
                  <p>Describe what you want to explain. AI will build a structured diagram that you can preview, copy and export.</p>
                </div>
              </div>

              <div className="diagram-studio-controls">
                <label className="question-field-label" htmlFor="diagram-topic">TOPIC OR DESCRIPTION</label>
                <textarea
                  id="diagram-topic"
                  className="settings-input question-textarea"
                  rows={5}
                  maxLength={2500}
                  value={diagramTopic}
                  onChange={(event) => setDiagramTopic(event.target.value)}
                  placeholder="Example: Explain how a browser loads a website — DNS lookup, TCP/TLS connection, HTTP request, server response and rendering."
                  disabled={diagramBusy}
                />
                <div className="diagram-studio-options">
                  <label>
                    <span className="question-field-label">DIAGRAM TYPE</span>
                    <StyledSelect className="settings-input" value={diagramType} onChange={(event) => setDiagramType(event.target.value)} disabled={diagramBusy}>
                      <option value="flowchart">Flowchart / Process</option>
                      <option value="sequence">Sequence diagram</option>
                      <option value="mindmap">Mind map</option>
                      <option value="class">Class diagram</option>
                      <option value="er">ER diagram</option>
                      <option value="state">State diagram</option>
                      <option value="timeline">Timeline</option>
                    </StyledSelect>
                  </label>
                  <label>
                    <span className="question-field-label">DETAIL LEVEL</span>
                    <StyledSelect className="settings-input" value={diagramDetail} onChange={(event) => setDiagramDetail(event.target.value)} disabled={diagramBusy}>
                      <option value="simple">Simple · Quick revision</option>
                      <option value="balanced">Balanced · Recommended</option>
                      <option value="detailed">Detailed · Deep understanding</option>
                    </StyledSelect>
                  </label>
                </div>
                <button type="button" className="generate-button question-generate-button" onClick={generateDiagram} disabled={diagramBusy || diagramTopic.trim().length < 8}>
                  {diagramBusy ? "Generating diagram..." : <><FiGitBranch /> Generate diagram</>}
                </button>
                {diagramBusy && <div className="answer-loading-preview" aria-live="polite"><div className="skeleton-line skeleton-line-short" /><div className="skeleton-line" /><div className="skeleton-line skeleton-line-medium" /></div>}
                {diagramError && <div className="error-message" role="alert">{diagramError}</div>}
                {!diagramBusy && diagramStatus && !diagramError && <div className="generation-status success-status"><FiCheckCircle /> {diagramStatus}</div>}
              </div>
            </div>

            {diagramCode && (
              <section className="result-card diagram-studio-result">
                <div className="result-toolbar">
                  <div>
                    <div className="section-kicker">YOUR GENERATED VISUAL</div>
                    <h3>{diagramTopic.trim().slice(0, 90)}</h3>
                  </div>
                  <div className="d-flex gap-2 flex-wrap">
                    <button type="button" className="download-button" onClick={copyDiagramCode}>{diagramCopied ? "Copied!" : "Copy source"}</button>
                    <button type="button" className="download-button" onClick={downloadDiagramSvg}><FiDownload /> SVG</button>
                  </div>
                </div>
                <div className="diagram-studio-preview" id="diagram-studio-preview">
                  <MermaidDiagram chart={diagramCode} onRenderError={repairDiagram} />
                </div>
              </section>
            )}
          </section>
        )}

        {/* QUESTION PAPER SOLVER PAGE */}
        {active === "Question Solver" && (
          <section className="question-solver-page">
            <div className="question-page-heading">
              <div>
                <div className="section-kicker">EXAM PREPARATION WORKSPACE</div>
                <h1>Question Paper Solver</h1>
                <p>Turn your question paper into clear, structured, exam-ready answers.</p>
              </div>
              <div className="question-page-badge"><FiZap /> AI-POWERED SOLUTIONS</div>
            </div>

            <div className="question-workspace-card">
              <div className="question-card-heading">
                <div className="question-card-icon"><FiFileText /></div>
                <div>
                  <h2>Prepare your question paper</h2>
                  <p>Upload a file or paste your questions below. You can edit the extracted text before generating answers.</p>
                </div>
              </div>

              <div className="question-upload-section">
                <label className="question-field-label" htmlFor="question-paper-file">UPLOAD QUESTION FILE <span>OPTIONAL</span></label>
                <input
                  id="question-paper-file"
                  className="settings-input question-file-input"
                  type="file"
                  accept=".pdf,.txt,.md,.csv,application/pdf,text/plain,text/markdown,text/csv"
                  onChange={handleQuestionFile}
                  disabled={questionBusy}
                />
                <p className="question-field-help">PDF up to 10 MB · TXT, MD or CSV up to 2 MB. Scanned PDFs are not supported yet.</p>
                {questionFileName && <div className="question-file-loaded"><FiCheckCircle /> Loaded: {questionFileName}</div>}
              </div>

              <div className="question-text-section">
                <div className="question-label-row">
                  <label className="question-field-label" htmlFor="question-paper-text">YOUR QUESTIONS</label>
                  <span>{questionText.length.toLocaleString()} characters</span>
                </div>
                <textarea
                  id="question-paper-text"
                  className="settings-input question-textarea"
                  value={questionText}
                  onChange={(event) => setQuestionText(event.target.value)}
                  onPaste={(event) => {
                    const pasted = event.clipboardData.getData("text");
                    const formatted = formatPastedQuestion(pasted);
                    if (formatted !== pasted) {
                      event.preventDefault();
                      const field = event.currentTarget;
                      const start = field.selectionStart;
                      const end = field.selectionEnd;
                      setQuestionText((current) => current.slice(0, start) + formatted + current.slice(end));
                    }
                  }}
                  placeholder={"Paste your questions here...\n\nQ1. Explain the OSI model.\nQ2. Differentiate TCP and UDP."}
                  rows={8}
                  disabled={questionBusy}
                />
                <p className="question-field-help">Tip: Keep question numbers and instructions in the text for well-organized answers.</p>
              </div>

              <div className="question-options-grid">
                <div className="question-option-field">
                  <label className="question-field-label" htmlFor="question-subject">SUBJECT <span>OPTIONAL</span></label>
                  <input
                    id="question-subject"
                    className="settings-input question-control"
                    value={questionSubject}
                    onChange={(event) => setQuestionSubject(event.target.value)}
                    placeholder="e.g. Computer Networks"
                    maxLength={120}
                    disabled={questionBusy}
                  />
                </div>
                <div className="question-option-field">
                  <label className="question-field-label" htmlFor="question-marks">MARKS PER ANSWER</label>
                  <select
                    id="question-marks"
                    className="settings-input question-control"
                    value={questionMarks}
                    onChange={(event) => setQuestionMarks(event.target.value)}
                    disabled={questionBusy}
                  >
                    {[1,2,3,4,5,6,8,10,12,15,20].map((mark) => (
                      <option key={mark} value={mark}>{mark} marks</option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="question-mark-detection" style={{ display: "flex", alignItems: "flex-start", gap: "10px", marginTop: "14px", cursor: "pointer" }}>
                <input type="checkbox" checked={questionDetectMarks} onChange={(event) => setQuestionDetectMarks(event.target.checked)} disabled={questionBusy} style={{ marginTop: "4px", accentColor: "var(--accent, #635bdb)" }} />
                <span><strong>Auto-detect marks for each question</strong></span>
              </label>

              <div className="question-submit-row">
                <button className="generate-button question-generate-button" onClick={generateAnswers} disabled={questionBusy || !questionText.trim()}>
                  {questionBusy ? <><span className="spinner-border spinner-border-sm" /> Generating answers...</> : <>Generate all answers </>}
                </button>
                <span className="question-language"><FiCheckCircle /> Output language: <strong>{language === "hinglish" ? "Hinglish" : language === "hindi" ? "Hindi" : "English"}</strong></span>
              </div>

              {questionError && <div className="error-message" role="alert">{questionError}</div>}
              {!questionBusy && questionStatus && !questionError && <div className="generation-status success-status"><FiCheckCircle /> {questionStatus}</div>}
            </div>

            {questionAnswers && (
              <section className="result-card question-result-card">
                <div className="result-toolbar">
                  <div>
                    <div className="section-kicker">YOUR GENERATED SOLUTIONS</div>
                    <h3>All answers are ready</h3>
                  </div>
                  <div className="d-flex gap-2 flex-wrap">
                    <button className="download-button" onClick={downloadQuestionAnswers}> <FiDownload /> Markdown </button>
                    <button className="download-button" onClick={downloadQuestionAnswersPdf}> <FiDownload /> PDF </button>
                  </div>
                </div>
                <div className="question-results-layout">
                  <nav className="question-answer-nav" aria-label="Question-wise answer navigation">
                    <div className="question-answer-nav-heading">
                      <span>IN THIS PAPER</span>
                      <strong>{questionAnswerSections.length} {questionAnswerSections.length === 1 ? "section" : "sections"}</strong>
                    </div>
                    {questionAnswerSections.map((section, index) => (
                      <button
                        type="button"
                        key={section.id || index}
                        className={activeQuestionIndex === index ? "active" : ""}
                        onClick={() => {
                          setActiveQuestionIndex(index);
                          document.getElementById(section.id || "question-answer-" + index)?.scrollIntoView({ behavior: "smooth", block: "start" });
                        }}
                      >
                        <span>{String(index + 1).padStart(2, "0")}</span>
                        <strong>{section.label}</strong>
                      </button>
                    ))}
                  </nav>
                  <div className="question-answer-sections">
                    {questionAnswerSections.map((section, index) => (
                      <article
                        className="question-answer-section markdown-output"
                        id={section.id || "question-answer-" + index}
                        key={section.id || index}
                      >
                        <div className="question-answer-section-header">
                          <div className="question-answer-section-kicker">QUESTION {String(index + 1).padStart(2, "0")}</div>
                          <div className="question-answer-actions">
                            {editingQuestionIndex === index ? (
                              <>
                                <button type="button" onClick={() => saveQuestionSectionEdit(index)}>Save changes</button>
                                <button type="button" className="subtle" onClick={() => { setEditingQuestionIndex(null); setQuestionEditDraft(""); }}>Cancel</button>
                              </>
                            ) : (
                              <>
                                <button type="button" onClick={() => copyQuestionSection(section.content)}>Copy answer</button>
                                <button type="button" className="subtle" onClick={() => { setEditingQuestionIndex(index); setQuestionEditDraft(section.content); }}>Edit answer</button>
                              </>
                            )}
                          </div>
                        </div>
                        {editingQuestionIndex === index ? (
                          <textarea
                            className="question-answer-editor"
                            value={questionEditDraft}
                            onChange={(event) => setQuestionEditDraft(event.target.value)}
                            aria-label={`Edit answer for ${section.label}`}
                          />
                        ) : (
                          <MarkdownWithDiagrams>{section.content}</MarkdownWithDiagrams>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              </section>
            )}
          </section>
        )}

        {active === "Learning Hub" && (
          <UnifiedLearning
            authenticated={Boolean(authUser)}
            onRequireLogin={() => { setAuthMode("login"); setAuthError(""); setAuthModalOpen(true); }}
            onOpenAssistant={() => navigateTo("Question Solver")}
          />
        )}

        {/* PROFILE PAGE */}
        {active === "Profile" && (
          <section className="account-page page-section">
            <div className="account-page-heading">
              <div>
                <div className="section-kicker">YOUR ACCOUNT</div>
                <h1>Profile</h1>
                <p>Manage your personal identity and see your learning workspace at a glance.</p>
              </div>
              <span className="account-plan-pill">{isProActive ? "PRO PLAN · ACTIVE" : "FREE PLAN"}</span>
            </div>

            <div className="account-hero-card">
              <div className="account-hero-avatar">
                {settings.profilePicture ? (
                  <img src={settings.profilePicture} alt="Profile" />
                ) : (
                  (settings.profileName.trim() || "U").split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")
                )}
              </div>
              <div className="account-hero-copy">
                <span className="account-overline">PERSONAL WORKSPACE</span>
                <h2>{settings.profileName.trim() || "Your name"}</h2>
                <p>Your NoteMap AI learning space</p>
              </div>
              <span className="account-status"><i /> Active workspace</span>
            </div>

            <div className="account-stats-grid">
              <article className="account-stat-card"><span>NOTES CREATED</span><strong>{notes.length}</strong><small>Your saved learning material</small></article>
              <article className="account-stat-card"><span>COLLECTIONS</span><strong>{collections.length}</strong><small>Organized study folders</small></article>
              <article className="account-stat-card"><span>STUDY PLANS</span><strong>{studyPlans.length}</strong><small>Your learning goals</small></article>
              <article className="account-stat-card"><span>QUIZ ATTEMPTS</span><strong>{quizAttempts.length}</strong><small>Your practice activity</small></article>
            </div>

            <div className="account-content-grid">
              <section className="account-panel">
                <div className="account-panel-heading"><div><h3>Personal information</h3><p>Update the name shown across your workspace.</p></div><span className="account-panel-icon"><FiBookOpen /></span></div>
                <div className="account-photo-editor">
                  <div className="account-photo-preview">
                    {settings.profilePicture ? (
                      <img src={settings.profilePicture} alt="Your profile" />
                    ) : (
                      (settings.profileName.trim() || "U").split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")
                    )}
                  </div>
                  <div className="account-photo-actions">
                    <strong>Profile picture</strong>
                    <p>Choose a JPG, PNG, WEBP or GIF image (up to 2 MB).</p>
                    <div className="account-photo-buttons">
                      <label className="account-photo-upload" htmlFor="account-profile-picture">Upload picture</label>
                      {settings.profilePicture && (
                        <button type="button" className="account-photo-remove" onClick={() => setSettings((previous) => ({ ...previous, profilePicture: "" }))}>Remove</button>
                      )}
                    </div>
                    <input
                      id="account-profile-picture"
                      className="account-photo-input"
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        if (!file.type.startsWith("image/") || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) {
                          alert("Please choose a JPG, PNG, WEBP or GIF image.");
                          event.target.value = "";
                          return;
                        }
                        if (file.size > 2 * 1024 * 1024) {
                          alert("Image size must be 2 MB or less.");
                          event.target.value = "";
                          return;
                        }
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result === "string") {
                            setSettings((previous) => ({ ...previous, profilePicture: reader.result }));
                          }
                        };
                        reader.onerror = () => alert("Could not read this image. Please try another file.");
                        reader.readAsDataURL(file);
                        event.target.value = "";
                      }}
                    />
                  </div>
                </div>
                <label className="settings-label" htmlFor="account-display-name">DISPLAY NAME</label>
                <input id="account-display-name" className="settings-input" value={settings.profileName} maxLength={50} onChange={(event) => setSettings((previous) => ({ ...previous, profileName: event.target.value }))} placeholder="Enter your name" />
                <div className="account-field-note">Your profile name and picture are saved automatically on this device.</div>
              </section>

              <section className="account-panel">
                <div className="account-panel-heading"><div><h3>Workspace details</h3><p>Current workspace and subscription information.</p></div><span className="account-panel-icon"><FiGrid /></span></div>
                <div className="account-detail-row"><span>Workspace</span><strong>Personal</strong></div>
                <div className="account-detail-row"><span>Plan</span><strong><i className="account-plan-dot" /> {isProActive ? "Pro (Active)" : "Free"}</strong></div>
                <div className="account-detail-row"><span>Data storage</span><strong>This browser</strong></div>
                <p className="account-notice">{authUser
              ? workspaceSyncStatus === "ready"
                ? "Your notes, collections, study plans, quiz attempts and preferences are syncing with your NoteMap AI account."
                : workspaceSyncStatus === "syncing"
                  ? "Your account workspace is being securely synced. Keep this page open until sync completes."
                  : workspaceSyncStatus === "error"
                    ? <>Cloud sync is temporarily unavailable. Your browser data is preserved. <button type="button" className="account-sync-retry" onClick={() => setWorkspaceSyncRetry((value) => value + 1)}>Retry sync</button></>
                    : "Your account workspace sync is being prepared."
              : "Guest workspace data stays in this browser. Sign in to migrate it and sync across your devices."}</p>
              </section>
            </div>

            <section className="account-panel account-shortcuts">
              <div className="account-panel-heading"><div><h3>Quick access</h3><p>Jump to the parts of NoteMap AI you use most.</p></div></div>
              <div className="account-shortcut-actions">
                <button type="button" onClick={() => navigateTo("Settings")}><FiSettings /><span><strong>Workspace settings</strong><small>Theme, language and preferences</small></span></button>
                <button type="button" onClick={() => navigateTo("My notes")}><FiBookOpen /><span><strong>My notes</strong><small>Browse your saved learning notes</small></span></button>
                <button type="button" onClick={() => navigateTo("Collections")}><FiBookmark /><span><strong>Collections</strong><small>Organize notes into folders</small></span></button>
              </div>
            </section>
          </section>
        )}

        {/* SETTINGS PAGE */}
        {active === "Pro" && (
          <section className="pro-page page-section">
            <div className="pro-hero">
              <div className="pro-hero-copy">
                <span className="pro-eyebrow"><FiZap /> NOTEMAP AI PRO</span>
                <h1>Study without limits.<br /><span>Learn without boundaries.</span></h1>
                <p>Unlock a smarter way to learn with more AI-powered notes, deeper explanations and revision tools built around your goals.</p>
                <div className="pro-hero-actions">
                  {isProActive ? (
                    <>
                      <button type="button" className="pro-primary-button" disabled><FiCheckCircle /> Pro is active</button>
                      <span>Your active subscription unlocks Pro access.</span>
                    </>
                  ) : (
                    <>
                      <button type="button" className="pro-primary-button" onClick={startProCheckout} disabled={proPaymentBusy || !proCheckoutInfo?.enabled}>{proPaymentBusy ? "Opening secure checkout…" : proCheckoutInfo?.enabled ? "Upgrade to Pro · " + new Intl.NumberFormat("en-IN", { style: "currency", currency: proCheckoutInfo.currency, maximumFractionDigits: 2 }).format(proCheckoutInfo.amount / 100) : "Pro checkout unavailable"} <FiZap /></button>
                      <span>{proCheckoutInfo?.enabled ? "30-day Pro access · Secure payment powered by Razorpay." : "Pro checkout will be available after Razorpay is configured."}</span>
                    </>
                  )}
                </div>
                <div className="pro-trust-points">
                  <span><FiCheckCircle /> Learn at your own pace</span>
                  <span><FiCheckCircle /> Your notes stay yours</span>
                </div>
              </div>
              <div className="pro-hero-art" aria-hidden="true">
                <div className="pro-orbit pro-orbit-one" />
                <div className="pro-orbit pro-orbit-two" />
                <div className="pro-glow-card">
                  <div className="pro-glow-icon"><FiZap /></div>
                  <span>YOUR LEARNING, LEVELLED UP</span>
                  <strong>Make every<br />study session count.</strong>
                  <div className="pro-mini-bars"><i /><i /><i /><i /><i /><i /><i /></div>
                  <small>AI-powered learning experience</small>
                </div>
                <div className="pro-float-chip pro-chip-notes"><FiBookOpen /> AI Notes</div>
                <div className="pro-float-chip pro-chip-revision"><FiTarget /> Smart revision</div>
              </div>
            </div>

            <div className="pro-section-heading">
              <span>WHY GO PRO</span>
              <h2>Everything you need to learn better</h2>
              <p>Spend less time organizing and more time understanding what matters.</p>
            </div>
            <div className="pro-benefit-grid">
              <article className="pro-benefit-card"><div className="pro-benefit-icon purple"><FiBookOpen /></div><h3>More AI-generated notes</h3><p>Create more detailed notes from your learning sources and keep your study momentum going.</p><span>AI NOTES</span></article>
              <article className="pro-benefit-card"><div className="pro-benefit-icon blue"><FiTarget /></div><h3>Smarter revision</h3><p>Turn important concepts into focused revision material and practice more effectively.</p><span>REVISION</span></article>
              <article className="pro-benefit-card"><div className="pro-benefit-icon orange"><FiZap /></div><h3>Deeper explanations</h3><p>Explore concepts with structured explanations designed to make complex topics easier.</p><span>UNDERSTANDING</span></article>
              <article className="pro-benefit-card"><div className="pro-benefit-icon green"><FiClock /></div><h3>More room to grow</h3><p>More flexibility for your learning workflow, so your ideas and study plans can keep growing.</p><span>FLEXIBILITY</span></article>
            </div>

            <div className="pro-comparison-card">
              <div className="pro-section-heading compact">
                <span>CHOOSE YOUR EXPERIENCE</span>
                <h2>Free to start. More with Pro.</h2>
                <p>Keep using NoteMap AI for free, or get ready for an expanded learning experience.</p>
              </div>
              <div className="pro-comparison-table">
                <div className="pro-comparison-row pro-comparison-header"><span>FEATURE</span><strong>FREE</strong><strong className="pro-column-highlight">PRO <FiZap /></strong></div>
                <div className="pro-comparison-row"><span>Study notes and library</span><strong><FiCheckCircle /></strong><strong className="pro-column-highlight"><FiCheckCircle /></strong></div>
                <div className="pro-comparison-row"><span>AI note generation</span><strong>5 per day</strong><strong className="pro-column-highlight">Higher limits*</strong></div>
                <div className="pro-comparison-row"><span>AI diagrams</span><strong>3 per day</strong><strong className="pro-column-highlight">Higher limits*</strong></div>
                <div className="pro-comparison-row"><span>Practice quizzes</span><strong>3 per day</strong><strong className="pro-column-highlight">No daily quota</strong></div>
                <div className="pro-comparison-row"><span>AI flashcard generation</span><strong>10 per day</strong><strong className="pro-column-highlight">No daily quota</strong></div>
                <div className="pro-comparison-row"><span>Revision tools</span><strong>Core tools</strong><strong className="pro-column-highlight">Enhanced*</strong></div>
                <div className="pro-comparison-row"><span>Advanced learning features</span><strong>—</strong><strong className="pro-column-highlight">Planned*</strong></div>
              </div>
              <small className="pro-comparison-note">*Planned Pro benefits. Exact limits and feature availability will be announced before launch.</small>
            </div>

            <div className="pro-launch-banner">
              <div><span>{isProActive ? "SUBSCRIPTION ACTIVE" : "FLEXIBLE ACCESS"}</span><h2>{isProActive ? "Your Pro learning space is unlocked." : "Upgrade when you are ready."}</h2><p>{isProActive ? "Your Pro access is valid until " + (authUser.subscriptionExpiresAt ? new Date(authUser.subscriptionExpiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : "your subscription ends") + "." : "A successful, verified Razorpay payment activates Pro for 30 days. Your existing notes remain yours."}</p></div>
              <button type="button" onClick={startProCheckout} disabled={isProActive || proPaymentBusy || !proCheckoutInfo?.enabled}>{isProActive ? "Pro is active" : proPaymentBusy ? "Please wait…" : "Upgrade securely"} <FiZap /></button>
            </div>
            {proPaymentMessage && <div className="pro-payment-message" role="status">{proPaymentMessage}</div>}
            {authUser && <section className="pro-payment-history"><div><span className="section-kicker">ACCOUNT BILLING</span><h3>Payment history</h3><p>Pro is a one-time 30-day purchase and does not auto-renew. Refund requests are reviewed manually; completed refunds are reconciled from Razorpay webhooks.</p></div>
              {proPaymentHistory.length ? proPaymentHistory.map(payment => <article key={payment.orderId}><div><strong>{new Intl.NumberFormat("en-IN", { style: "currency", currency: payment.currency || "INR" }).format((payment.amount || 0) / 100)}</strong><small>{payment.paidAt ? new Date(payment.paidAt).toLocaleDateString("en-IN") : "Payment pending"} · {payment.status}</small></div><div><span>{payment.refundRequest ? "Refund " + payment.refundRequest.status : payment.refundStatus === "refunded" ? "Refunded" : payment.refundStatus === "partial" ? "Partially refunded" : ""}</span>{payment.status === "paid" && !payment.refundRequest && payment.refundStatus !== "refunded" && <button type="button" disabled={proPaymentBusy} onClick={() => submitRefundRequest(payment.orderId)}>Request refund</button>}</div></article>) : <p className="pro-payment-empty">No payment records yet.</p>}
            </section>}

            <div className="pro-faq-section">
              <div className="pro-section-heading compact"><span>GOOD TO KNOW</span><h2>Frequently asked questions</h2></div>
              <div className="pro-faq-list">
                <details><summary>Can I continue using NoteMap AI for free?</summary><p>Yes. Your existing free workspace and its core features will remain available.</p></details>
                <details><summary>How long does Pro access last?</summary><p>Each successful payment activates 30 days of Pro access. A new successful payment extends the expiry from the current end date.</p></details>
                <details><summary>Will I lose my notes if I don't upgrade?</summary><p>No. Your existing notes and saved learning material will remain part of your workspace.</p></details>
                <details><summary>How is my payment verified?</summary><p>NoteMap AI verifies the Razorpay payment signature and captured payment on the server. Signed webhooks provide an additional payment confirmation path.</p></details>
              </div>
            </div>
          </section>
        )}

        {active === "Settings" && (
          <section className="settings-page page-section">
            <div className="section-kicker">
              PERSONALIZE YOUR WORKSPACE
            </div>

            <h3>Settings</h3>

            <p className="settings-description">
              Manage your profile and customize your NoteMap AI experience.
            </p>

            {/* Appearance */}
            <div className="settings-card">
              <div className="settings-card-heading">
                <div className="settings-icon">
                  <FiGrid />
                </div>

                <div>
                  <h4>Appearance</h4>
                  <p>Choose how your workspace looks.</p>
                </div>
              </div>

              <div className="settings-options">
                <button
                  className={`theme-option ${
                    settings.theme === "light" ? "selected" : ""
                  }`}
                  onClick={() =>
                    setSettings((previous) => ({
                      ...previous,
                      theme: "light"
                    }))
                  }
                >
                  <span className="theme-preview light-preview">
                    <span />
                    <span />
                    <span />
                  </span>

                  <strong>Light mode</strong>
                  <small>Bright and clean</small>
                </button>

                <button
                  className={`theme-option ${
                    settings.theme === "dark" ? "selected" : ""
                  }`}
                  onClick={() =>
                    setSettings((previous) => ({
                      ...previous,
                      theme: "dark"
                    }))
                  }
                >
                  <span className="theme-preview dark-preview">
                    <span />
                    <span />
                    <span />
                  </span>

                  <strong>Dark mode</strong>
                  <small>Easy on the eyes</small>
                </button>
              </div>
            </div>

            {/* Language */}
            <div className="settings-card">
              <div className="settings-card-heading">
                <div className="settings-icon">
                  <FiBookOpen />
                </div>

                <div>
                  <h4>Default notes language</h4>
                  <p>
                    Choose the language used for new AI-generated notes.
                  </p>
                </div>
              </div>

              <StyledSelect
                className="settings-input"
                value={settings.defaultLanguage}
                onChange={(e) => {
                  const selectedLanguage = e.target.value;

                  setSettings((previous) => ({
                    ...previous,
                    defaultLanguage: selectedLanguage
                  }));

                  setLanguage(selectedLanguage);
                }}
              >
                <option value="hinglish">Hinglish</option>
                <option value="hindi">Hindi (हिन्दी)</option>
                <option value="english">English</option>
              </StyledSelect>

              <small className="settings-hint">
                This preference automatically updates the generator's
                language selection.
              </small>
            </div>

            {/* Workspace preferences */}
            <div className="settings-card workspace-preferences-card">
              <div className="settings-card-heading">
                <div className="settings-icon"><FiSliders /></div>
                <div>
                  <h4>Workspace preferences</h4>
                  <p>Set how NoteMap AI behaves when you open your workspace.</p>
                </div>
              </div>
              <div className="workspace-preference-grid">
                <label className="workspace-preference-field">
                  <span>DEFAULT AI NOTE STYLE</span>
                  <StyledSelect className="settings-input" value={settings.defaultMode || "detailed"} onChange={(event) => {
                    const value = event.target.value;
                    setSettings((previous) => ({ ...previous, defaultMode: value }));
                    setMode(value);
                  }}>
                    <option value="detailed">Detailed notes</option>
                    <option value="revision">Quick revision</option>
                    <option value="interview">Interview preparation</option>
                  </StyledSelect>
                  <small>Also updates the current note generator mode.</small>
                </label>
                <label className="workspace-preference-field">
                  <span>DEFAULT NOTES LIBRARY VIEW</span>
                  <StyledSelect className="settings-input" value={settings.defaultNoteView || "grid"} onChange={(event) => {
                    const value = event.target.value;
                    setSettings((previous) => ({ ...previous, defaultNoteView: value }));
                    setNoteView(value);
                  }}>
                    <option value="grid">Grid view</option>
                    <option value="list">List view</option>
                  </StyledSelect>
                  <small>Choose how saved notes are displayed.</small>
                </label>
              </div>
              <div className="workspace-preference-toggle">
                <div>
                  <strong>Show workspace sidebar</strong>
                  <small>Keep navigation visible while using NoteMap AI.</small>
                </div>
                <label className="settings-toggle">
                  <input type="checkbox" checked={sidebarVisible} onChange={(event) => setSidebarVisible(event.target.checked)} />
                  <span />
                </label>
              </div>
            </div>

            {/* Notifications */}
            <div className="settings-card settings-row-card">
              <div className="settings-card-heading">
                <div className="settings-icon">
                  <FiBell />
                </div>

                <div>
                  <h4>Notifications</h4>
                  <p>
                    Enable or disable app notification preferences.
                  </p>
                </div>
              </div>

              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={settings.notifications}
                  onChange={(e) =>
                    setSettings((previous) => ({
                      ...previous,
                      notifications: e.target.checked
                    }))
                  }
                />

                <span />
              </label>
            </div>

            <div className="settings-footer">
              <FiCheckCircle />
              Your preferences are applied to the current workspace.
            </div>
          </section>
        )}

        {editingNote && (
          <div className="note-preview-backdrop edit-note-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingNote(null); }}>
            <section className="note-edit-modal" role="dialog" aria-modal="true" aria-labelledby="note-edit-title">
              <div className="note-preview-header">
                <div><div className="section-kicker">LIBRARY EDITOR</div><h2 id="note-edit-title">Edit note details</h2><p>Update the title, subject, tag or study content.</p></div>
                <button type="button" className="note-preview-close" onClick={() => setEditingNote(null)} aria-label="Close editor">×</button>
              </div>
              <form className="note-edit-form" onSubmit={saveNoteEdits}>
                <label>Note title<input autoFocus value={editingNote.title} onChange={(event) => setEditingNote((previous) => ({ ...previous, title: event.target.value }))} required /></label>
                <div className="note-edit-fields">
                  <label>Subject<input value={editingNote.subject || ""} onChange={(event) => setEditingNote((previous) => ({ ...previous, subject: event.target.value }))} /></label>
                  <label>Tag<input value={editingNote.tag || ""} onChange={(event) => setEditingNote((previous) => ({ ...previous, tag: event.target.value }))} /></label>
                </div>
                <div className="note-editor-toolbar" role="toolbar" aria-label="Study content formatting">
                  <button type="button" onClick={() => wrapNoteEditorSelection("**", "**")}><strong>B</strong> Bold</button>
                  <button type="button" onClick={() => wrapNoteEditorSelection("## ", "")}>H2</button>
                  <button type="button" onClick={() => wrapNoteEditorSelection("==", "==")}>Highlight</button>
                  <button type="button" onClick={() => wrapNoteEditorSelection("- ", "")}>• List</button>
                  <span>Markdown supported</span>
                </div>
                <label>Study content<textarea ref={noteEditorRef} rows={14} value={editingNote.content || ""} onChange={(event) => setEditingNote((previous) => ({ ...previous, content: event.target.value }))} placeholder="Write or paste your study notes here..." /></label>
                {(editingNote.versionHistory || []).length > 0 && <details className="note-version-history"><summary>Version history · {editingNote.versionHistory.length} saved versions</summary>{editingNote.versionHistory.map((version, index) => <div key={version.savedAt || index}><span>{new Date(version.savedAt).toLocaleString()}</span><button type="button" onClick={() => setEditingNote((previous) => ({ ...previous, content: version.content || "" }))}>Restore this version</button></div>)}</details>}
                <div className="note-edit-actions"><button type="button" className="note-edit-cancel" onClick={() => setEditingNote(null)}>Cancel</button><button type="submit" className="note-edit-save"><FiCheckCircle /> Save changes</button></div>
              </form>
            </section>
          </div>
        )}

        {previewNote && (
          <div className="note-preview-backdrop" role="presentation" onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPreviewNote(null);
          }}>
            <section className="note-preview-modal" role="dialog" aria-modal="true" aria-labelledby="note-preview-title">
              <div className="note-preview-header">
                <div>
                  <div className="section-kicker">NOTE PREVIEW</div>
                  <h2 id="note-preview-title">{previewNote.title}</h2>
                  <p>{previewNote.subject} · {previewNote.tag}</p>
                </div>
                <button type="button" className="note-preview-close" onClick={() => setPreviewNote(null)} aria-label="Close note preview">×</button>
              </div>
              <div className="note-reader-toolbar">
                <div className="note-reader-actions">
                  <button type="button" onClick={() => copyNoteContent(previewNote.content)}><FiFileText /> {copyStatus || "Copy notes"}</button>
                  <button type="button" onClick={() => downloadTxt(previewNote.content, previewNote.title)}><FiDownload /> Markdown</button>
                  <button type="button" onClick={() => downloadPdf(previewNote.content, previewNote.title)}><FiDownload /> PDF</button>
                </div>
                <span className="note-reader-bookmark-count"><FiBookmark /> {(previewNote.bookmarkedSections || []).length} bookmarked sections</span>
              </div>
              <div className="note-reader-layout">
                {previewHeadings.length > 0 && (
                  <aside className="note-reader-toc">
                    <div className="note-reader-toc-title">ON THIS PAGE</div>
                    {previewHeadings.map((heading) => (
                      <button type="button" key={heading.id} className={`note-reader-toc-link level-${heading.level}`} onClick={() => jumpToNoteSection(heading.id)}>{heading.title}</button>
                    ))}
                    {(previewNote.bookmarkedSections || []).length > 0 && (
                      <div className="note-reader-saved">
                        <div className="note-reader-toc-title">BOOKMARKED</div>
                        {previewNote.bookmarkedSections.map((bookmark) => (
                          <button type="button" key={bookmark.id} onClick={() => jumpToNoteSection(bookmark.id)}><FiBookmark /> {bookmark.title}</button>
                        ))}
                      </div>
                    )}
                  </aside>
                )}
                <div className="note-preview-content">
                  {previewNote.content?.trim() ? (() => {
                    let headingIndex = 0;
                    const renderHeading = (Tag) => ({ children }) => {
                      const current = previewHeadings[headingIndex++];
                      if (!current) return <Tag>{children}</Tag>;
                      const isBookmarked = (previewNote.bookmarkedSections || []).some((item) => item.id === current.id);
                      return <Tag id={current.id} className="note-reader-heading">
                        <span>{children}</span>
                        <button type="button" className={`section-bookmark-button ${isBookmarked ? "is-bookmarked" : ""}`} title={isBookmarked ? "Remove section bookmark" : "Bookmark this section"} aria-label={isBookmarked ? "Remove section bookmark" : "Bookmark this section"} onClick={() => toggleSectionBookmark(previewNote.id, current.id, current.title)}><FiBookmark fill={isBookmarked ? "currentColor" : "none"} /></button>
                      </Tag>;
                    };
                    const highlightedContent = String(previewNote.content).replace(/==([^=\n]+)==/g, "**[[HIGHLIGHT]]$1[[/HIGHLIGHT]]**");
                    return <ReactMarkdown components={{
                      strong({ children }) {
                        const value = Children.toArray(children).join("");
                        if (value.includes("[[HIGHLIGHT]]")) return <mark>{value.replace("[[HIGHLIGHT]]", "").replace("[[/HIGHLIGHT]]", "")}</mark>;
                        return <strong>{children}</strong>;
                      },
                      h1: renderHeading("h1"),
                      h2: renderHeading("h2"),
                      h3: renderHeading("h3"),
                      code({ className, children, ...props }) {
                        const match = /language-(\\w+)/.exec(className || "");
                        const source = String(children).replace(/\\n$/, "");
                        if (match?.[1]?.toLowerCase() === "mermaid") return <MermaidDiagram chart={source} />;
                        return <code className={className} {...props}>{children}</code>;
                      },
                      img({ src, alt, ...props }) {
                        if (src === "generate-image" || src === "notemap-ai-image") return <GeneratedImage prompt={alt} />;
                        return <img src={src} alt={alt || ""} loading="lazy" {...props} />;
                      }
                    }}>{highlightedContent}</ReactMarkdown>;
                  })() : <div className="note-preview-empty">This starter note is a sample library item and does not contain generated note content yet. Generate a note from a YouTube lecture to see its full content here.</div>}
                </div>
              </div>
              <div className="note-preview-footer">
                <span>{previewNote.date || "Recently added"}</span>
                <button type="button" onClick={() => setPreviewNote(null)}>Close reader</button>
              </div>
            </section>
          </div>
        )}

        {pdfPaywallOpen && (
          <div className="note-preview-backdrop pdf-paywall-backdrop" role="presentation">
            <section className="pdf-paywall-modal" role="dialog" aria-modal="true" aria-labelledby="pdf-paywall-title">
              <div className="pdf-paywall-toolbar">
                <span className="pdf-paywall-brand"><FiFileText /> NoteMap AI · PDF Reader</span>
                <button type="button" className="note-preview-close" onClick={() => { setPdfPaywallOpen(false); if (pdfPaywallPreviewUrl) URL.revokeObjectURL(pdfPaywallPreviewUrl); setPdfPaywallPreviewUrl(""); setPdfPaywallBlob(null); }} aria-label="Close PDF unlock">×</button>
              </div>
              <div className="pdf-paywall-page">
                {pdfPaywallPreviewUrl && <iframe src={pdfPaywallPreviewUrl + "#page=1&toolbar=0"} title="First page PDF preview" />}
                <div className="pdf-paywall-lock-card">
                  <span className="pdf-paywall-lock-icon">🔒</span>
                  <h2 id="pdf-paywall-title">Unlock this PDF</h2>
                  <span className="pdf-paywall-used">Your lifetime free PDF has been used</span>
                  <p>Unlock <strong>{pdfPaywallTitle}</strong> with a one-time payment of ₹5. This purchase gives you permanent access to this PDF on your account.</p>
                  <button type="button" className="pdf-paywall-buy" disabled={pdfPaywallBusy} onClick={async () => {
                    if (pdfPaywallBusy) return;
                    setPdfPaywallBusy(true); setPdfPaywallMessage("");
                    try {
                      const orderResponse = await fetch("/api/pdf-checkout", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ pdfHash: pdfPaywallHash }) });
                      const order = await orderResponse.json().catch(() => ({}));
                      if (!orderResponse.ok) throw new Error(order.error || "Could not start PDF checkout.");
                      if (order.alreadyUnlocked) {
                        const objectUrl = URL.createObjectURL(pdfPaywallBlob);
                        const anchor = document.createElement("a"); anchor.href = objectUrl; anchor.download = pdfPaywallFilename; document.body.appendChild(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
                        setPdfPaywallOpen(false); return;
                      }
                      if (!window.Razorpay) {
                        await new Promise((resolve, reject) => {
                          let script = document.querySelector("[data-razorpay-checkout]");
                          if (script) { if (window.Razorpay) return resolve(); script.addEventListener("load", resolve, { once: true }); script.addEventListener("error", reject, { once: true }); return; }
                          script = document.createElement("script"); script.src = "https://checkout.razorpay.com/v1/checkout.js"; script.async = true; script.dataset.razorpayCheckout = "true"; script.onload = resolve; script.onerror = reject; document.body.appendChild(script);
                        });
                      }
                      if (!window.Razorpay) throw new Error("Secure checkout is unavailable. Please try again.");
                      const checkout = new window.Razorpay({
                        key: order.keyId, amount: order.amount, currency: order.currency, name: order.name, description: order.description, order_id: order.orderId, prefill: order.prefill, theme: { color: "#7657e8" },
                        handler: async (payment) => {
                          try {
                            const verifyResponse = await fetch("/api/pdf-verify", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payment) });
                            const verified = await verifyResponse.json().catch(() => ({}));
                            if (!verifyResponse.ok || !verified.activated) throw new Error(verified.error || "Payment verification is pending.");
                            const objectUrl = URL.createObjectURL(pdfPaywallBlob);
                            const anchor = document.createElement("a"); anchor.href = objectUrl; anchor.download = "notemap-study-notes.pdf"; document.body.appendChild(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
                            setPdfPaywallOpen(false); setPdfPaywallMessage("Payment verified. This PDF is now permanently unlocked.");
                            if (pdfPaywallPreviewUrl) URL.revokeObjectURL(pdfPaywallPreviewUrl); setPdfPaywallPreviewUrl(""); setPdfPaywallBlob(null);
                          } catch (error) { setPdfPaywallMessage(error.message || "Payment verification failed."); }
                          finally { setPdfPaywallBusy(false); }
                        },
                        modal: { ondismiss: () => setPdfPaywallBusy(false) }
                      });
                      checkout.on("payment.failed", (event) => { setPdfPaywallMessage(event?.error?.description || "Payment was not completed. Your PDF remains locked."); setPdfPaywallBusy(false); });
                      checkout.open();
                    } catch (error) { setPdfPaywallMessage(error.message || "Unable to open checkout."); setPdfPaywallBusy(false); }
                  }}>
                    {pdfPaywallBusy ? "Processing..." : "✦ Unlock this PDF · ₹5"}
                  </button>
                  {pdfPaywallMessage && <p className="pdf-paywall-message" role="status">{pdfPaywallMessage}</p>}
                  <small>Secure one-time payment via Razorpay · No recurring charge</small>
                </div>
              </div>
            </section>
          </div>
        )}

        {pdfPreviewUrl && (
          <div className="note-preview-backdrop guest-pdf-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) { URL.revokeObjectURL(pdfPreviewUrl); setPdfPreviewUrl(""); } }}>
            <section className="guest-pdf-modal" role="dialog" aria-modal="true" aria-labelledby="guest-pdf-title">
              <div className="note-preview-header"><div><div className="section-kicker">GUEST PDF PREVIEW · PAGE 1</div><h2 id="guest-pdf-title">{pdfPreviewTitle}</h2><p>Preview the first page. Sign in to unlock the rest of your study material.</p></div><button type="button" className="note-preview-close" onClick={() => { URL.revokeObjectURL(pdfPreviewUrl); setPdfPreviewUrl(""); }} aria-label="Close PDF preview">×</button></div>
              <iframe className="guest-pdf-frame" src={pdfPreviewUrl + "#page=1&toolbar=0"} title="First page PDF preview" />
              <div className="guest-pdf-lock"><span className="guest-pdf-lock-icon"><FiCheckCircle /></span><div><strong>Page 2 and the remaining pages are locked</strong><p>Create a free account or sign in to continue reading and use your Free plan workspace.</p></div><div className="guest-pdf-actions"><button type="button" onClick={() => { setAuthMode("login"); setAuthModalOpen(true); }}>Sign in</button><button type="button" onClick={() => { setAuthMode("register"); setAuthModalOpen(true); }}>Create free account</button></div></div>
            </section>
          </div>
        )}

        {commandOpen && (
          <div className="command-palette-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommandOpen(false); }}>
            <section className="command-palette" role="dialog" aria-modal="true" aria-label="Search and quick actions">
              <div className="command-search-row">
                <FiSearch />
                <input autoFocus value={commandQuery} onChange={(event) => setCommandQuery(event.target.value)} placeholder="Search notes, topics or jump to a page..." aria-label="Search all notes and actions" />
                <kbd>ESC</kbd>
              </div>
              <div className="command-palette-body">
                {!commandQuery.trim() && (
                  <>
                    <div className="command-group-label">QUICK ACTIONS</div>
                    <div className="command-action-grid">
                      {[
                        ["Overview", "Dashboard", <FiGrid />],
                        ["My notes", "Browse all notes", <FiBookOpen />],
                        ["Saved", "Open bookmarked notes", <FiBookmark />],
                        ["Collections", "Organize your notes", <FiGrid />],
                        ["Question Solver", "Solve exam questions", <FiFileText />],
                        ["Settings", "Personalize workspace", <FiSettings />]
                      ].map(([page, description, icon]) => (
                        <button type="button" className="command-action" key={page} onClick={() => { navigateTo(page); setCommandOpen(false); }}>
                          <span>{icon}</span><span><strong>{page}</strong><small>{description}</small></span>
                        </button>
                      ))}
                    </div>
                    {recentSearches.length > 0 && (
                      <>
                        <div className="command-group-label command-recent-label">RECENT SEARCHES</div>
                        <div className="command-recent-list">
                          {recentSearches.map((item) => <button type="button" key={item} onClick={() => setCommandQuery(item)}><FiClock /> {item}</button>)}
                        </div>
                      </>
                    )}
                  </>
                )}
                {commandQuery.trim() && (
                  <>
                    <div className="command-group-label">MATCHING NOTES</div>
                    {notes.filter((note) => (String(note.title || "") + " " + String(note.subject || "") + " " + String(note.tag || "") + " " + String(note.collection || "") + " " + String(note.content || "")).toLowerCase().includes(commandQuery.trim().toLowerCase())).slice(0, 8).map((note) => (
                      <button type="button" className="command-note-result" key={note.id} onClick={() => openCommandNote(note, commandQuery)}>
                        <span className={"command-note-icon " + (note.color || "violet")}><FiFileText /></span>
                        <span><strong>{note.title}</strong><small>{note.subject || "Study notes"} · {note.collection || "Uncategorized"}</small></span>
                        
                      </button>
                    ))}
                    {!notes.some((note) => (String(note.title || "") + " " + String(note.subject || "") + " " + String(note.tag || "") + " " + String(note.collection || "") + " " + String(note.content || "")).toLowerCase().includes(commandQuery.trim().toLowerCase())) && (
                      <div className="command-no-results"><FiSearch /><strong>No matching notes found</strong><span>Try a different title, subject or keyword.</span></div>
                    )}
                  </>
                )}
              </div>
              <div className="command-palette-footer"><span><kbd>Ctrl</kbd> + <kbd>K</kbd> to open</span><span><kbd>/</kbd> search · <kbd>Esc</kbd> close</span></div>
            </section>
          </div>
        )}

        {/* Footer */}
        <footer className="footer">
          <div className="footer-brand">
            <span className="footer-brand-mark">N</span>
            <span className="footer-brand-name">NoteMap <b>AI</b></span>
          </div>
          <p className="footer-tagline">Turn every lesson into lasting knowledge.</p>
          <div className="footer-meta">
            <span>Made for curious minds <b>✦</b></span>
            <span>© 2026 NoteMap AI</span>
          </div>
        </footer>
      </main>
    </div>
  );
}

