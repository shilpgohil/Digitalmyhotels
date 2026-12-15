"use client";
/**
 * InlineCameraCapture — opens a camera inline for document/selfie capture.
 * Features:
 *  - Front/back camera toggle (staff choose per their workflow).
 *  - "Upload Photo" fallback for devices that block camera access or prefer
 *    gallery selection on mobile.
 *  - Mirrors the preview only when facingMode === "user".
 */
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Camera, FlipHorizontal, Upload } from "lucide-react";

interface InlineCameraCaptureProps {
  onCapture: (file: File) => void;
  onClose: () => void;
  /** Starting camera direction. Defaults to "environment" (back camera) for ID proofs. */
  initialFacing?: "user" | "environment";
}

export function InlineCameraCapture({
  onCapture,
  onClose,
  initialFacing = "environment",
}: InlineCameraCaptureProps) {
  const t = useTranslations("checkin");
  const tc = useTranslations("common");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [ready, setReady] = useState(false);
  const [facing, setFacing] = useState<"user" | "environment">(initialFacing);
  useEffect(() => {
    setFacing(initialFacing);
  }, [initialFacing]);

  // Start (or restart) the camera stream whenever `facing` changes.
  useEffect(() => {
    let cancelled = false;
    setReady(false);

    // Stop any existing stream before opening a new one.
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("unsupported");
        }
        const constraintsList: MediaStreamConstraints[] = [
          {
            video: {
              facingMode: { ideal: facing },
              width: { ideal: 2560 },
              height: { ideal: 1440 },
            },
            audio: false,
          },
          {
            video: {
              facingMode: { ideal: facing },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          },
          {
            video: { facingMode: { ideal: facing } },
            audio: false,
          },
        ];
        let stream: MediaStream | null = null;
        let lastError: unknown;
        for (const constraints of constraintsList) {
          try {
            stream = await navigator.mediaDevices.getUserMedia(constraints);
            break;
          } catch (err) {
            lastError = err;
            if (
              err instanceof DOMException &&
              (err.name === "NotAllowedError" || err.name === "NotFoundError")
            ) {
              throw err;
            }
          }
        }
        if (!stream) {
          throw lastError ?? new Error("Could not open camera stream");
        }
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === "function") {
          try {
            const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
              focusMode?: string[];
            };
            if (Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
              await videoTrack.applyConstraints({
                advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Best-effort continuous autofocus; ignore if unsupported.
          }
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setReady(true);
      } catch {
        toast.error(t("cameraUnavailable"));
        onCloseRef.current();
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [facing, t]);

  const capture = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          toast.error(t("captureFailed"));
          return;
        }
        onCapture(new File([blob], "photo.jpg", { type: "image/jpeg" }));
        onClose();
      },
      "image/jpeg",
      0.95,
    );
  };

  /** Handle gallery/file selection as an alternative to live capture. */
  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    onCapture(file);
    onClose();
  };

  return (
    <div className="space-y-2 rounded-lg border border-gold-400 bg-white p-2">
      {/* Camera preview — mirror only when using the front-facing camera */}
      <video
        ref={videoRef}
        muted
        playsInline
        className={`w-full rounded-md bg-black ${facing === "user" ? "-scale-x-100" : ""}`}
      />
      {/* Hidden file input for gallery fallback */}
      <input
        ref={uploadRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileSelected}
      />
      {/* flex-wrap ensures buttons don't overflow the camera widget on
          narrow mobile screens — they wrap to a second line if needed. */}
      <div className="flex flex-wrap gap-2">
        {/* Capture — takes full remaining width on its row */}
        <button
          type="button"
          onClick={capture}
          disabled={!ready}
          className="flex-1 min-w-[80px] inline-flex h-[42px] items-center justify-center gap-1.5 rounded-lg bg-navy-900 px-3 text-xs font-semibold text-white hover:bg-navy-900/90 disabled:opacity-50"
        >
          <Camera className="size-3.5" aria-hidden />
          {t("capture")}
        </button>

        {/* Flip camera */}
        <button
          type="button"
          onClick={() => setFacing((f) => (f === "user" ? "environment" : "user"))}
          title={t("switchCamera")}
          aria-label={t("switchCamera")}
          className="inline-flex h-[42px] w-[42px] items-center justify-center rounded-lg border text-xs hover:bg-muted"
        >
          <FlipHorizontal className="size-4" aria-hidden />
        </button>

        {/* Upload from gallery */}
        <button
          type="button"
          onClick={() => uploadRef.current?.click()}
          title={t("uploadPhoto")}
          aria-label={t("uploadPhoto")}
          className="inline-flex h-[42px] w-[42px] items-center justify-center rounded-lg border text-xs hover:bg-muted"
        >
          <Upload className="size-4" aria-hidden />
        </button>

        {/* Cancel */}
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-[42px] items-center justify-center rounded-lg border px-3 text-xs font-medium hover:bg-muted"
        >
          {tc("cancel")}
        </button>
      </div>
    </div>
  );
}
