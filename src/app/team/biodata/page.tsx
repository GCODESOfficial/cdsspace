import BiodataForm from "@/components/team/BiodataForm";

export const dynamic = "force-dynamic";

export default function TeamBiodataPage() {
  return (
    <main className="mx-auto max-w-[900px] p-4 sm:p-7">
      <header className="mb-6">
        <p className="text-sm font-semibold text-[#0A4FE8]">HR</p>
        <h1 className="mt-1 text-3xl font-bold text-[#07133B]">Biodata</h1>
        <p className="mt-2 text-sm text-slate-500">
          The details the company needs to hold for you: where you are from, who to reach in an emergency, anything we
          must know before anyone treats you, and where your salary goes. Everyone completes this once.
        </p>
      </header>
      <BiodataForm />
    </main>
  );
}
