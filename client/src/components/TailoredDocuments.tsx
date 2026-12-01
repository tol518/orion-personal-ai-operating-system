import { useEffect, useState } from "react";
import type { TailoredApplication } from "../lib/api";

const mime = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", md: "text/markdown", txt: "text/plain" };

export default function TailoredDocuments({ packet }: { packet: TailoredApplication }) {
  const [downloads, setDownloads] = useState<{ cv: string; letter: string }>();
  useEffect(() => {
    const bytes = Uint8Array.from(atob(packet.file), char => char.charCodeAt(0));
    const cv = URL.createObjectURL(new Blob([bytes], { type: mime[packet.format] }));
    const letter = URL.createObjectURL(new Blob([packet.letter], { type: "text/plain;charset=utf-8" }));
    setDownloads({ cv, letter });
    return () => { URL.revokeObjectURL(cv); URL.revokeObjectURL(letter); };
  }, [packet]);
  const role = packet.role.replace(/[^\p{L}\p{N} -]/gu, "").trim() || "Application";
  return <section aria-label="Prepared documents">
    <h3>{packet.role}</h3>
    {packet.warning && <p>{packet.warning}</p>}
    {downloads && <div className="hunting-job__actions">
      <a href={downloads.cv} download={role + " - CV." + packet.format}>Download CV ({packet.format.toUpperCase()})</a>
      <a href={downloads.letter} download={role + " - Cover letter.txt"}>Download cover letter</a>
    </div>}
    {packet.projects.length > 0 && <p>Selected projects · {packet.projects.map((project, index) =>
      <span key={project.name}>{index > 0 && ", "}<a href={project.url} target="_blank" rel="noreferrer">{project.name}</a></span>)}</p>}
    <details><summary>Review cover letter</summary><p style={{ whiteSpace: "pre-wrap" }}>{packet.letter}</p></details>
  </section>;
}
