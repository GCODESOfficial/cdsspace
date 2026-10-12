"use client";

import { useEffect, useState } from "react";

/**
 * The language the reader has chosen, as the accessibility widget stores it.
 *
 * Documents follow this rather than being translated in the browser after they
 * render: a proposal shown in French is also downloaded in French. The hook
 * starts on English so the server and the first client render agree, then
 * settles on the stored choice.
 */
export function useSelectedLanguage() {
  const [lang, setLang] = useState("en");

  useEffect(() => {
    const read = () => {
      try { setLang(localStorage.getItem("cds.lang") || "en"); } catch { setLang("en"); }
    };
    read();
    const onSet = (event: Event) => setLang(String((event as CustomEvent).detail || "en"));
    window.addEventListener("cds-set-lang", onSet);
    window.addEventListener("cds-lang-detected", onSet);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("cds-set-lang", onSet);
      window.removeEventListener("cds-lang-detected", onSet);
      window.removeEventListener("storage", read);
    };
  }, []);

  return lang;
}
