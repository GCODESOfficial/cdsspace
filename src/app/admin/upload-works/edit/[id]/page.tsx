/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @next/next/no-img-element */
"use client"

import type React from "react"
import { isVideoCover } from "@/lib/work-cover";

import { useState, useEffect, useMemo, type FormEvent } from "react"
import { useRouter, useParams } from "next/navigation"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { EnhancedEditor, type ImageType } from "@/components/enhanced-editor"
import { Loader2, ImageIcon, Maximize2, Share2, X as XIcon } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { CATEGORIES } from "@/lib/constants"
import {
  WorkDetailPreview,
  useHeroUrl,
  type WorkPreviewImage,
} from "@/components/marketing/WorkDetailPreview"

export default function EditWorkPage() {
  const router = useRouter()
  const params = useParams()

  const [coverImage, setCoverImage] = useState<File | null>(null)
  const [coverImagePreview, setCoverImagePreview] = useState<string>("")
  const [originalCoverImage, setOriginalCoverImage] = useState("")

  const [title, setTitle] = useState<string>("")
  const [description, setDescription] = useState<string>("")
  const [category, setCategory] = useState<string>("")
  const [industry, setIndustry] = useState<string>("")
  const [projectScope, setProjectScope] = useState<string>("")
  const [deliverables, setDeliverables] = useState<string>("")
  const [timeline, setTimeline] = useState<string>("")
  const [projectImages, setProjectImages] = useState<ImageType[]>([])
  const [originalImages, setOriginalImages] = useState<ImageType[]>([])
  const [workId, setWorkId] = useState<string | number | null>(null)

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [imagesLoaded, setImagesLoaded] = useState<boolean>(false)
  const [debugInfo, setDebugInfo] = useState<any>({})

  // Debug effect to monitor projectImages changes
  useEffect(() => {
    console.log("Project images updated:", projectImages)
  }, [projectImages])

  useEffect(() => {
    if (params.id) {
      fetchWorkDetails(params.id as string)
    }
  }, [params.id])

  async function fetchWorkDetails(id: string) {
    try {
      setLoading(true)
      setError(null)

      console.log("Fetching work details for ID:", id)
      setDebugInfo((prev: any) => ({ ...prev, workId: id }))

      // Fetch with the original ID
      const { data: workData, error: workError } = await supabase.from("works").select("*").eq("id", id).single()

      if (workError) {
        console.error("Error fetching work data:", workError)
        setDebugInfo((prev: any) => ({ ...prev, workError: workError.message }))
        throw workError
      }

      console.log("Work data fetched:", workData)
      setDebugInfo((prev: any) => ({ ...prev, workData }))

      // Store the work ID directly
      setWorkId(workData.id)

      // Use the ID from the fetched work data for subsequent queries
      const workId = workData.id

      // Fetch work images
      const { data: imagesData, error: imagesError } = await supabase
        .from("work_images")
        .select("*")
        .eq("work_id", workId)
        .order("position")

      if (imagesError) {
        console.error("Error fetching work images:", imagesError)
        setDebugInfo((prev: any) => ({ ...prev, imagesError: imagesError.message }))
        throw imagesError
      }

      console.log("Work images fetched:", imagesData)
      setDebugInfo((prev: any) => ({ ...prev, imagesData }))

      // Set work data
      setTitle(workData.title || "")
      setDescription(workData.description || "")
      setIndustry(workData.industry || "")
      setProjectScope(workData.project_scope || "")
      setDeliverables(workData.deliverables || "")
      setTimeline(workData.timeline || "")

      // Set category if it exists
      if (workData.category) {
        setCategory(workData.category)
      }

      // Set cover image
      if (workData.cover_image) {
        setOriginalCoverImage(workData.cover_image)
        setCoverImagePreview(workData.cover_image)
      }

      // Process images
      if (imagesData && imagesData.length > 0) {
        const processedImages = imagesData.map((img) => ({
          id: img.id,
          file: null, // No file for existing images
          preview: img.image_url,
          originalUrl: img.image_url,
          image_url: img.image_url,
          position: img.position || 0,
          size: img.transformations?.size || { width: 100, height: 100 },
          isFullWidth: img.transformations?.isFullWidth ?? false,
          spanRows: img.transformations?.spanRows || 1,
          transformations: img.transformations || {},
        }))

        console.log("Processed images:", processedImages)
        setDebugInfo((prev: any) => ({ ...prev, processedImages }))

        setProjectImages(processedImages)
        setOriginalImages(processedImages)
      } else {
        console.log("No images found for this work")
        setProjectImages([])
        setOriginalImages([])
      }

      setImagesLoaded(true)
    } catch (error: any) {
      console.error("Error fetching work details:", error)
      setError(error.message || "Failed to load project details.")
      setDebugInfo((prev: any) => ({ ...prev, finalError: error.message }))
      toast.error("Failed to load project details.")
    } finally {
      setLoading(false)
    }
  }

  const handleCoverImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setCoverImage(file)
      setCoverImagePreview(URL.createObjectURL(file))
    }
  }

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value)
  }

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDescription(e.target.value)
  }

  const validateForm = () => {
    console.log("Validating form. Project images:", projectImages.length)

    if (!title.trim()) {
      toast.error("Please enter a project title")
      return false
    }

    if (!category) {
      toast.error("Please select a category")
      return false
    }

    return true
  }

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (validateForm()) {
      handleFinalSubmit()
    }
  }
  

  const handleFinalSubmit = async () => {
    if (!validateForm()) return

    if (!coverImage && !originalCoverImage) {
      toast.error("Cover image is required")
      return
    }

    if (!workId) {
      toast.error("Invalid work ID")
      return
    }

    try {
      setIsSubmitting(true)

      // Upload a changed cover; otherwise keep the existing URL.
      let coverImagePath = originalCoverImage
      if (coverImage) {
        coverImagePath = await uploadViaServer(coverImage, "covers")
      }

      // Build the full desired image set (in current order). New images (with a
      // `file`) get uploaded; existing images keep their URL.
      // One upload at a time. Opening every upload together saturated the
      // connection and the ones that lost the race failed outright.
      const images: Array<{ image_url: string | null | undefined; position: number; transformations: Record<string, unknown> }> = []
      for (const [index, image] of projectImages.entries()) {
        const imageUrl = image.file
          ? await uploadViaServer(image.file as File, "works")
          : (image.image_url || image.originalUrl)
        images.push({
          image_url: imageUrl,
          position: image.position ?? index,
          transformations: {
            ...(image.transformations || {}),
            size: image.size ?? image.transformations?.size ?? { width: 100, height: 100 },
            isFullWidth: image.isFullWidth ?? image.transformations?.isFullWidth ?? false,
            spanRows: image.spanRows ?? image.transformations?.spanRows ?? 1,
          },
        })
      }

      const res = await fetch(`/api/admin/works/${workId}`, {
        method: "PUT",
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
          images,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Please try again.")

      toast.success("Work updated successfully")
      router.push("/admin")
    } catch (error: any) {
      console.error("Error updating work:", error)
      toast.error(`Error updating work: ${error.message || "Please try again."}`)
    } finally {
      setIsSubmitting(false)
    }
  }

  // Upload one file through the server route (service-role storage, RLS-proof).
  const uploadViaServer = async (file: File, folder: "covers" | "works"): Promise<string> => {
    // As on the upload page, the portfolio keeps the original file.
    const prepared = file
    const fd = new FormData()
    fd.append("file", prepared)
    fd.append("folder", folder)

    let res: Response
    try {
      res = await fetch("/api/admin/works/upload", { method: "POST", body: fd })
    } catch {
      const size = (prepared.size / 1048576).toFixed(1)
      throw new Error(`${file.name} (${size}MB) did not reach the server. Check your connection and try again, or use a smaller file.`)
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.ok) throw new Error(data?.error || `${file.name} could not be uploaded.`)
    return data.url as string
  }

  // Create a handler function for the EnhancedEditor's onImagesChange prop
  const handleImagesChange = (images: ImageType[]) => {
    console.log("Images changed:", images)
    // Only update state if the images have actually changed
    const imagesJson = JSON.stringify(images)
    const currentImagesJson = JSON.stringify(projectImages)

    if (imagesJson !== currentImagesJson) {
      setProjectImages(images)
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
  const previewCover = coverImagePreview || originalCoverImage || null
  const [heroUrl, setHeroUrl] = useHeroUrl(previewImages, previewCover)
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

  if (loading) {
    return (
      <div className="min-h-screen bg-white text-black p-6 flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4" />
          <p>Loading project details...</p>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-white text-black p-6 flex items-center justify-center">
        <div className="text-center">
          <p className="text-red-500 mb-4">Error: {error}</p>
          <Button variant="outline" onClick={() => router.push("/admin")}>
            Back to Dashboard
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50 text-black">
      <div className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-8">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-[#07133B]">{title || "Edit work"}</h1>
            <p className="text-xs text-slate-500">Changes show in the preview as you type. Nothing is published until you save.</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" className="hover:bg-blue-50 cursor-pointer" onClick={() => router.push("/admin")}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleFinalSubmit}
              disabled={isSubmitting}
              className="rounded-lg bg-[#0A4FE8] text-white hover:bg-[#083FC0]"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving
                </>
              ) : (
                "Save changes"
              )}
            </Button>
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-[1600px] gap-6 px-5 py-6 sm:px-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,760px)]">
        <div className="min-w-0">
        <form onSubmit={handleSubmit} className="space-y-6">
          <Card>
            <CardContent className="space-y-3 p-6">
              <div>
                <Label htmlFor="coverImage" className="mb-2 text-lg">Cover image</Label>
                <p className="mb-3 text-xs leading-snug text-gray-500">
                  <span className="font-semibold text-gray-700">Recommended: 1200 x 1500 px</span> (4:5 portrait).
                  Keep the subject centred: the card is about 397x496 px on the home page and 443x504 px on the Work
                  page, so edges may crop slightly. JPG, PNG, or WebP, under 2 MB.
                  A short MP4 or WebM works too: it plays on loop, silently.
                </p>
                <div className="flex flex-wrap items-start gap-4">
                  <div className="relative h-[150px] w-[120px] shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                    {previewCover && (isVideoCover(previewCover) || coverImage?.type.startsWith("video/")) ? (
                      <video src={previewCover} autoPlay loop muted playsInline className="h-full w-full object-cover" />
                    ) : previewCover ? (
                      <img src={previewCover} alt="Cover" className="h-full w-full object-cover" />
                    ) : (
                      <div className="grid h-full w-full place-items-center text-slate-300">
                        <ImageIcon className="h-7 w-7" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-[240px] flex-1 space-y-2">
                    <Input id="coverImage" type="file" accept="image/*,video/mp4,video/webm,video/quicktime" onChange={handleCoverImageChange} />
                    <p className="text-xs text-slate-500">
                      {coverImage
                        ? "New cover selected. It replaces the old one when you save."
                        : previewCover
                          ? "This is the cover currently published."
                          : "No cover yet. One is required before you can save."}
                    </p>
                    {coverImage && (
                      <button
                        type="button"
                        onClick={() => {
                          setCoverImage(null)
                          setCoverImagePreview("")
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-[#0A4FE8]"
                      >
                        <XIcon className="h-3.5 w-3.5" /> Undo, keep the published cover
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6 space-y-4">
              <div>
                <Label htmlFor="title" className="mb-2 text-lg">Title</Label>
                <Input
                  id="title"
                  value={title}
                  onChange={handleTitleChange}
                  placeholder="Enter project title"
                  className="bg-white border-gray-300"
                />
              </div>

              <div>
                <Label htmlFor="description" className="mb-2 text-lg">Description</Label>
                <Textarea
                  id="description"
                  value={description}
                  onChange={handleDescriptionChange}
                  placeholder="Enter project description"
                  rows={5}
                  className="bg-white border-gray-300 h-full min-h-[80px]"
                />
              </div>

              <div>
                <Label htmlFor="category" className="mb-2 text-lg">Category</Label>
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger className="bg-white border-gray-300">
                    <SelectValue placeholder="Select a category" />
                  </SelectTrigger>
                  <SelectContent className="rounded-lg bg-[#0A4FE8] cursor-pointer text-white  border-gray-300">
                    {CATEGORIES.map((cat) => (
                      <SelectItem key={cat.slug} value={cat.name}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                <div>
                  <Label htmlFor="industry" className="mb-2 text-lg">Industry</Label>
                  <Input
                    id="industry"
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    placeholder="e.g. Web3 / Blockchain Technology"
                    className="bg-white border-gray-300"
                  />
                </div>
                <div>
                  <Label htmlFor="timeline" className="mb-2 text-lg">Timeline</Label>
                  <Input
                    id="timeline"
                    value={timeline}
                    onChange={(e) => setTimeline(e.target.value)}
                    placeholder="e.g. 3 months"
                    className="bg-white border-gray-300"
                  />
                </div>
                <div>
                  <Label htmlFor="project_scope" className="mb-2 text-lg">Project Scope</Label>
                  <p className="text-xs text-gray-500 mb-1.5">One item per line.</p>
                  <Textarea
                    id="project_scope"
                    value={projectScope}
                    onChange={(e) => setProjectScope(e.target.value)}
                    rows={4}
                    placeholder={"Brand Identity\nUI/UX Design\nPrototyping\nDevelopment"}
                    className="bg-white border-gray-300 min-h-[100px]"
                  />
                </div>
                <div>
                  <Label htmlFor="deliverables" className="mb-2 text-lg">Deliverables</Label>
                  <p className="text-xs text-gray-500 mb-1.5">One item per line.</p>
                  <Textarea
                    id="deliverables"
                    value={deliverables}
                    onChange={(e) => setDeliverables(e.target.value)}
                    rows={4}
                    placeholder={"Logo\nLanding page\nApp UI\nAdmin Dashboard"}
                    className="bg-white border-gray-300 min-h-[100px]"
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              {imagesLoaded ? (
                <EnhancedEditor initialImages={projectImages} onImagesChange={handleImagesChange} />
              ) : (
                <div className="flex items-center justify-center p-8">
                  <Loader2 className="h-8 w-8 animate-spin mr-2" />
                  <p>Loading images...</p>
                </div>
              )}
            </CardContent>
          </Card>

        </form>
        </div>

        {/* Live preview: the project page as a visitor will see it. */}
        <aside className="min-w-0">
          <div className="xl:sticky xl:top-[86px]">
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-xs font-semibold uppercase text-slate-400">Live preview</p>
              <p className="text-[11px] text-slate-400">
                {heroUrl ? "Hero chosen the way the live page chooses it" : "Add an image to set the hero"}
              </p>
            </div>
            <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
              {/* The public overlay's own header, so the preview is complete. */}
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
              <div className="max-h-[calc(100vh-180px)] overflow-y-auto">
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