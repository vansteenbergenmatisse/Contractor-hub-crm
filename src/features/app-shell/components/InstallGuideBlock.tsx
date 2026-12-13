import type { InstallGuide } from "../api/install";

// One device's install steps inside the Install the app sheet.
export function InstallGuideBlock({ guide }: { guide: InstallGuide }) {
  return (
    <div style={{ marginTop: 12 }}>
      <h3 className="fd-fbs" style={{ fontWeight: 600, color: "var(--heading-color)" }}>{guide.title}</h3>
      {guide.steps.length > 1 ? (
        <ol className="fd-fbs" style={{ paddingLeft: 20, listStyle: "decimal" }}>
          {guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : (
        <p className="fd-fbs">{guide.steps[0]}</p>
      )}
      {guide.note ? <p className="fd-fbs">{guide.note}</p> : null}
    </div>
  );
}
