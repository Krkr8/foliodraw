import { useEffect, useState } from "react";

/** No vault to show: the first start, or its folder is gone or can't be read (`unreadable`). */
export function Welcome({ unreadable, onReady }: { unreadable: string | null; onReady(): void }) {
  const { vault } = window.folio;
  const [suggested, setSuggested] = useState("");
  const [problem, setProblem] = useState("");
  const [missing, setMissing] = useState<string | null>(); // undefined while loading
  useEffect(() => {
    void vault.suggested().then(setSuggested);
    void vault.missing().then(setMissing);
  }, []);

  const use = async (folder: string | null) => {
    if (!folder) return;
    try {
      await vault.use(folder);
      onReady();
    } catch {
      setProblem(`FolioDraw can't write to ${folder}. Choose another folder.`);
    }
  };

  if (missing === undefined) return null;
  const lost = missing ?? unreadable;
  if (lost)
    return (
      <main className="screen" data-screen="welcome">
        <div>
          <h1>{missing ? "Your vault isn't there" : "Your vault can't be read"}</h1>
          <p>
            {missing
              ? "FolioDraw can't find this folder. If it's on another drive, connect it and look again. If you moved it, choose where it is now."
              : "The folder is there, but FolioDraw may not open it. Check its permissions and look again, or choose another folder."}
          </p>
          <p className="screen-path">
            <bdi>{lost}</bdi>
          </p>
          {problem && <p role="alert">{problem}</p>}
          <div className="screen-actions">
            <button className="primary" onClick={() => void vault.find().then((found) => (found ? onReady() : setProblem("It still isn't there.")))}>
              Look again
            </button>
            <button onClick={() => void vault.pick().then(use)}>Choose another folder</button>
          </div>
        </div>
      </main>
    );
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
