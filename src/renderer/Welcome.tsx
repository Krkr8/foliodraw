import { useEffect, useState } from "react";

/** The first start: where should documents go? */
export function Welcome({ onReady }: { onReady(): void }) {
  const { vault } = window.folio;
  const [suggested, setSuggested] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => void vault.suggested().then(setSuggested), []);

  const use = async (folder: string | null) => {
    if (!folder) return;
    try {
      await vault.use(folder);
      onReady();
    } catch {
      setProblem(`FolioDraw can't write to ${folder}. Choose another folder.`);
    }
  };

  return (
    <main className="screen" data-screen="welcome">
      <div>
        <h1>Where should your drawings go?</h1>
        <p>FolioDraw keeps them as files in a normal folder on your computer. You can put it anywhere, and an existing FolioDraw folder works too.</p>
        <p className="screen-path">
          <bdi>{suggested}</bdi>
        </p>
        {problem && <p role="alert">{problem}</p>}
        <div className="screen-actions">
          <button className="primary" disabled={!suggested} onClick={() => void use(suggested)}>
            Use this folder
          </button>
          <button onClick={() => void vault.pick().then(use)}>Choose another folder</button>
        </div>
      </div>
    </main>
  );
}
