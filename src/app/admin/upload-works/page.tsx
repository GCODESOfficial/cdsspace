/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @next/next/no-img-element */
"use client"

import { buildWorkDraft, downloadWorkDraft, readWorkDraft, workDraftFileName } from "@/lib/work-draft-file"
import type React from "react"
import { useState, useEffect, useMemo, useRef, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { EnhancedEditor, type ImageType } from "@/components/enhanced-editor"
import { toast } from "sonner"
import { CATEGORIES } from "@/lib/constants"
import { FolderOpen, Upload, ImagePlus, Loader2, Save, X, Maximize2, Share2 } from "lucide-react"
import {
  WorkDetailPreview,
  useHeroUrl,
  type WorkPreviewImage,
} from "@/components/marketing/WorkDetailPreview"

export default function UploadWorkPage() {
  const router = useRouter()
  const [coverImage, setCoverImage] = useState<File | null>(null)
  const [uploadStep, setUploadStep] = useState("")
  const [coverImagePreview, setCoverImagePreview] = useState("")
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [category, setCategory] = useState("")
  const [industry, setIndustry] = useState("")
  const [projectScope, setProjectScope] = useState("")
  const [deliverables, setDeliverables] = useState("")
  const [timeline, setTimeline] = useState("")
  const [projectImages, setProjectImages] = useState<ImageType[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [draftBusy, setDraftBusy] = useState("")
  const draftInputRef = useRef<HTMLInputElement>(null)

  /**
   * Writes the whole work to a file on this computer.
   *
   * Putting a work together is half an hour of choosing and ordering images.
   * Saving it means a closed tab, a failed publish or a change of machine no
   * longer costs that time.
   */
  const saveDraftToComputer = async () => {
    setDraftBusy("save")
    try {
      const draft = await buildWorkDraft({
        title, description, category, industry, projectScope, deliverables, timeline,
        cover: coverImage,
        images: projectImages,
      })
      downloadWorkDraft(draft)
      toast.success(`Draft saved as ${workDraftFileName(title)}`)
    } catch (error: any) {
      toast.error(error?.message || "The draft could not be saved.")
    } finally {
      setDraftBusy("")
    }
  }

  /** Opens a saved draft and puts everything back where it was. */
  const openDraftFromComputer = async (file: File) => {
    setDraftBusy("open")
    try {
      const draft = await readWorkDraft(file)
      setTitle(draft.title)
      setDescription(draft.description)
      setCategory(draft.category)
      setIndustry(draft.industry)
      setProjectScope(draft.projectScope)
      setDeliverables(draft.deliverables)
      setTimeline(draft.timeline)
      if (draft.cover) {
        setCoverImage(draft.cover)
        setCoverImagePreview(URL.createObjectURL(draft.cover))
      }
      // `id` is numeric on this type, and the editor keys rows by position.
      setProjectImages(draft.images.map((image, index) => ({
        file: image.file,
        preview: URL.createObjectURL(image.file),
        position: image.position ?? index,
        size: image.size ?? { width: 100, height: 100 },
        isFullWidth: image.isFullWidth ?? false,
        spanRows: image.spanRows ?? 1,
        transformations: image.transformations,
      })))
      const saved = draft.savedAt ? new Date(draft.savedAt) : null
      toast.success(saved ? `Draft from ${saved.toLocaleString()} opened.` : "Draft opened.")
    } catch (error: any) {
      toast.error(error?.message || "That draft could not be opened.")
    } finally {
      setDraftBusy("")
    }
  }

  const handleCoverImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) { setCoverImage(file); setCoverImagePreview(URL.createObjectURL(file)) }
  }

  // A cover can be a short film, which the gallery plays on loop.
  const coverIsVideo = coverImage ? coverImage.type.startsWith("video/") : false

  const validateForm = () => {
    if (!title.trim()) { toast.error("Please enter a project title"); return false }
    const hasImages = projectImages.some((img) => img.file)
    if (!hasImages) { toast.error("Please add at least one image"); return false }
    return true
  }

  // Upload a single file through the server route (service-role storage, so it
  // is not blocked by browser RLS). Returns the public URL.
  const uploadViaServer = async (file: File, folder: "covers" | "works"): Promise<string> => {
    // The portfolio keeps the work at the size it was made. Nothing is
    // resampled here: the server stores the original bytes, and uploading one
    // file at a time is what keeps that affordable.
    const prepared = file
    const fd = new FormData()
    fd.append("file", prepared)
    fd.append("folder", folder)

    let res: Response
    try {
      res = await fetch("/api/admin/works/upload", { method: "POST", body: fd })
    } catch {
      // fetch itself rejected, so no response came back at all. Saying
      // "Failed to fetch" tells nobody anything; this says what to do.
      const size = (prepared.size / 1048576).toFixed(1)
      throw new Error(`${file.name} (${size}MB) did not reach the server. Check your connection and try again, or use a smaller file.`)
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.ok) throw new Error(data?.error || `${file.name} could not be uploaded.`)
    return data.url as string
  }

  const handleFinalSubmit = async () => {
    if (!validateForm()) return
    if (!coverImage) { toast.error("A cover image or video is required"); return }
    if (!category) { toast.error("Please select a category"); return }
    const imagesToAdd = projectImages.filter((img) => img.file)
    if (imagesToAdd.length === 0) { toast.error("Please add at least one image"); return }

    try {
      setIsSubmitting(true)

      // 1. Upload cover + every project image (each as its own small request).
      setUploadStep(`Preparing ${imagesToAdd.length + 1} files`)
      const coverImagePath = await uploadViaServer(coverImage, "covers")

      const uploadedImages: Array<{ image_url: string; position: number; transformations: Record<string, unknown> }> = []
      for (const [index, image] of imagesToAdd.entries()) {
        setUploadStep(`Uploading image ${index + 1} of ${imagesToAdd.length}`)
        const imagePath = await uploadViaServer(image.file as File, "works")
        uploadedImages.push({
          image_url: imagePath,
          position: image.position ?? index,
          transformations: {
            size: image.size ?? { width: 100, height: 100 },
            isFullWidth: image.isFullWidth ?? false,
            spanRows: image.spanRows ?? 1,
            ...image.transformations,
          },
        })
      }
      setUploadStep("Saving the work")

      // 2. Persist the work + images server-side (glashQuery, bypasses RLS).
      const res = await fetch("/api/admin/works", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description,
          cover_image: coverImagePath,
          category,
          industry: industry.trim() || null,
          project_scope: projectScope.trim() || null,
          deliverables: deliverables.trim() || null,
          timeline: timeline.trim() || null,
          images: uploadedImages,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Please try again.")

      toast.success("Work uploaded successfully")
      router.push("/admin")
    } catch (error: any) {
      // Stay on the page so the error is visible and the user can retry.
      toast.error(`Error: ${error.message || "Please try again."}`)
    } finally {
      setIsSubmitting(false)
      setUploadStep("")
    }
  }

  // What the live project page would show, from the form as it stands. The same
  // component renders both, so this is the page itself rather than a mock-up.
  const previewImages: WorkPreviewImage[] = useMemo(
    () =>
      projectImages
        .map((image, index) => ({
          id: String(image.id ?? `new-${index}`),
          url: image.preview || image.image_url || image.originalUrl || "",
        }))
        .filter((image) => image.url),
    [projectImages],
  )
  const [heroUrl, setHeroUrl] = useHeroUrl(previewImages, coverImagePreview || null)
  const previewWork = useMemo(
    () => ({
      title: title || null,
      description: description || null,
      category: category || null,
      industry: industry || null,
      project_scope: projectScope || null,
      deliverables: deliverables || null,
      timeline: timeline || null,
    }),
    [title, description, category, industry, projectScope, deliverables, timeline],
  )

  return (
    <div className="p-5 sm:p-8">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[#0A4FE8] text-sm font-semibold">Portfolio</p>
          <h1 className="text-[28px] font-bold text-[#0D1B39] tracking-tight">Upload new work</h1>
          <p className="text-xs text-gray-500">The preview on the right is the project page as a visitor will see it.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* The draft lives on this computer, not on a server, so it survives
              a closed tab and can be carried to another machine. */}
          <input
            ref={draftInputRef}
            type="file"
            accept=".cdswork,application/json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) void openDraftFromComputer(file)
            }}
          />
          <button
            type="button"
            onClick={() => draftInputRef.current?.click()}
            disabled={Boolean(draftBusy) || isSubmitting}
            title="Open a draft saved earlier on this computer"
            className="inline-flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-2 text-sm text-gray-600 transition hover:bg-gray-50 hover:text-gray-800 disabled:opacity-50"
          >
            {draftBusy === "open" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderOpen className="h-4 w-4" />} Open draft
          </button>
          <button
            type="button"
            onClick={() => void saveDraftToComputer()}
            disabled={Boolean(draftBusy) || isSubmitting}
            title="Save this work to your computer so you can continue later"
            className="inline-flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-2 text-sm text-gray-600 transition hover:bg-gray-50 hover:text-gray-800 disabled:opacity-50"
          >
            {draftBusy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save draft
          </button>
          <button onClick={() => router.push("/admin")} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700 border border-gray-200 rounded-xl hover:bg-gray-50 transition">
            Cancel
          </button>
          <button type="button" onClick={handleFinalSubmit} disabled={isSubmitting}
            className="flex items-center gap-2 px-5 py-2.5 bg-[#0A4FE8] text-white text-sm font-medium rounded-xl hover:bg-[#083EC0] transition disabled:opacity-50">
            {isSubmitting ? <><Loader2 className="w-4 h-4 animate-spin" /> {uploadStep || "Uploading"}</> : <><Upload className="w-4 h-4" /> Publish work</>}
          </button>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,760px)]">
      {/* Form */}
      <div className="min-w-0 space-y-6">
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6 space-y-5">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Cover image or video</label>
            <p className="text-[11px] text-gray-500 leading-snug mb-2">
              <span className="font-semibold text-gray-700">Recommended: 1200 x 1500 px</span> (4:5 portrait).
              Keep the subject centred: the card is about 397x496 px on the home page and 443x504 px on the Work
              page, so edges may crop slightly. JPG, PNG, or WebP, under 2 MB.
              A short MP4 or WebM works too: it plays on loop, silently, so keep it a few seconds and under 150 MB.
            </p>
            <div className="flex flex-wrap items-start gap-4">
              <div className="relative h-[150px] w-[120px] shrink-0 overflow-hidden rounded-xl border border-gray-200 bg-gray-50">
                {coverImagePreview && coverIsVideo ? (
                  <video src={coverImagePreview} autoPlay loop muted playsInline className="h-full w-full object-cover" />
                ) : coverImagePreview ? (
                  <img src={coverImagePreview} alt="Cover" className="h-full w-full object-cover" />
                ) : (
                  <div className="grid h-full w-full place-items-center text-gray-300"><ImagePlus className="h-7 w-7" /></div>
                )}
              </div>
              <div className="min-w-[240px] flex-1 space-y-2">
                <input type="file" accept="image/*,video/mp4,video/webm,video/quicktime" onChange={handleCoverImageChange}
                  className="text-sm text-gray-600 file:mr-3 file:py-1.5 file:px-4 file:rounded-lg file:border file:border-gray-200 file:text-sm file:font-medium file:bg-gray-50 file:text-gray-700 hover:file:bg-gray-100 file:cursor-pointer" />
                {coverImagePreview && (
                  <button type="button" onClick={() => { setCoverImage(null); setCoverImagePreview("") }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-[#0A4FE8]">
                    <X className="h-3.5 w-3.5" /> Remove
                  </button>
                )}
              </div>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Category</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-100 cursor-pointer">
              <option value="">Select a category</option>
              {CATEGORIES.map((cat) => <option key={cat.slug} value={cat.name}>{cat.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Project Title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Enter project title"
              className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 transition" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Description</label>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Enter project description" rows={4}
              className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 resize-none focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 transition" />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Industry</label>
              <input value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder="e.g. Web3 / Blockchain Technology"
                className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 transition" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Timeline</label>
              <input value={timeline} onChange={(e) => setTimeline(e.target.value)} placeholder="e.g. 3 months"
                className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 transition" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Project Scope</label>
              <p className="text-[11px] text-gray-400 mb-1.5">One item per line.</p>
              <textarea value={projectScope} onChange={(e) => setProjectScope(e.target.value)} rows={4}
                placeholder={"Brand Identity\nUI/UX Design\nPrototyping\nDevelopment"}
                className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 resize-none focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 transition" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Deliverables</label>
              <p className="text-[11px] text-gray-400 mb-1.5">One item per line.</p>
              <textarea value={deliverables} onChange={(e) => setDeliverables(e.target.value)} rows={4}
                placeholder={"Logo\nLanding page\nApp UI\nAdmin Dashboard"}
                className="w-full px-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 resize-none focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 transition" />
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          <EnhancedEditor initialImages={[]} onImagesChange={(images) => setProjectImages(images)} />
        </div>

      </div>

      {/* Live preview: the project page as a visitor will see it. */}
      <aside className="min-w-0">
        <div className="xl:sticky xl:top-6">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-xs font-semibold uppercase text-gray-400">Live preview</p>
            <p className="text-[11px] text-gray-400">
              {heroUrl ? "Hero chosen the way the live page chooses it" : "Add an image to set the hero"}
            </p>
          </div>
          <div className="overflow-hidden rounded-3xl border border-gray-200 bg-white shadow-sm">
            <header className="flex items-center justify-between gap-3 border-b border-gray-100 bg-white/95 px-5 py-4 md:px-10">
              <div className="flex min-w-0 items-center gap-3">
                <h2 className="truncate text-[18px] font-semibold tracking-tight text-[#040B37] md:text-[22px]">
                  {title || "Untitled project"}
                </h2>
                {category && (
                  <span className="hidden shrink-0 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-700 sm:inline-block">
                    Completed
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2 text-gray-400">
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-sm font-medium">
                  <Maximize2 className="h-4 w-4" />
                  <span className="hidden sm:inline">Expand</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-sm font-medium">
                  <Share2 className="h-4 w-4" />
                  <span className="hidden sm:inline">Share</span>
                </span>
              </div>
            </header>
            <div className="max-h-[calc(100vh-150px)] overflow-y-auto">
              <WorkDetailPreview
                work={previewWork}
                images={previewImages}
                heroUrl={heroUrl}
                onHeroFailed={() => setHeroUrl(null)}
                emptyMessage="Add project images on the left and they appear here."
              />
            </div>
          </div>
        </div>
      </aside>
      </div>
    </div>
  )
}