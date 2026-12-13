import { useEffect, useState, type CSSProperties } from "react";
import {
  ApiError,
  fetchApi,
  trainingChartGeneratorApi,
  type GeneratorImagePage,
  type GeneratorImageRecord,
} from "@/lib/api";
import { captureImageSession, imageSessionCurrent, openAccountImageUrl, releaseAccountObjectUrl } from "@/session/imageBlobs";
import { KeyValueGrid, WarningNote } from "@/features/workspace/fields";
import { BalancedRows, workspaceSurface } from "@/features/workspace/layout";

const SAMPLE = 16;
const PAGE = 20;

const checkerboard: CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg, #d4d4d4 25%, transparent 25%), linear-gradient(-45deg, #d4d4d4 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d4d4d4 75%), linear-gradient(-45deg, transparent 75%, #d4d4d4 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
  backgroundColor: "#f0f0f0",
};

function useImagePage(runId: string, offset: number, limit: number, label: string | null, symbol: string | null) {
  const [page, setPage] = useState<GeneratorImagePage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (limit < 1) {
      setPage(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    trainingChartGeneratorApi
      .listImages(runId, { offset, limit, label, symbol })
      .then((next) => {
        if (cancelled) return;
        setPage(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPage(null);
        setError(err instanceof ApiError && err.status === 404 ? "This run has no dataset archive." : "The chart list could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId, offset, limit, label, symbol]);

  return { page, error, loading };
}

function RecordedChart({
  runId,
  filename,
  alt,
  onMeasure,
}: {
  runId: string;
  filename: string;
  alt: string;
  onMeasure?: (size: { width: number; height: number }) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    const stamp = captureImageSession();
    setUrl(null);
    setFailed(false);
    void (async () => {
      try {
        const response = await fetchApi(trainingChartGeneratorApi.imagePath(runId, filename), { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const blob = await response.blob();
        const next = openAccountImageUrl(blob, stamp);
        if (!next) return;
        objectUrl = next;
        if (!cancelled && imageSessionCurrent(stamp)) setUrl(objectUrl);
        else releaseAccountObjectUrl(objectUrl);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      releaseAccountObjectUrl(objectUrl);
    };
  }, [runId, filename]);

  if (failed) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-md border border-[#FCA5A5]/30 px-2 text-center text-[12px] text-[#FCA5A5]">
        This chart could not be retrieved.
      </div>
    );
  }
  if (!url) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-md border border-[#2E2E2E] text-[12px] text-[#FAFAFA]/45">
        Loading chart
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-md border border-[#2E2E2E]" style={checkerboard}>
      <img
        src={url}
        alt={alt}
        className="aspect-square w-full object-contain"
        onLoad={(event) => onMeasure?.({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
      />
    </div>
  );
}

function caption(image: GeneratorImageRecord): string {
  if (!image.parsed_from_filename || !image.label) return "Name not in the chart pattern";
  return `Label ${image.label}`;
}

function ChartButton({
  runId,
  image,
  selected,
  onSelect,
}: {
  runId: string;
  image: GeneratorImageRecord;
  selected: boolean;
  onSelect: (filename: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(image.filename)}
      className={`${workspaceSurface} flex h-full flex-col p-2 text-left ${selected ? "ring-1 ring-[#FAFAFA]/70" : ""}`}
    >
      <RecordedChart runId={runId} filename={image.filename} alt={image.filename} />
      <span className="mt-2 block text-[12.5px] text-[#FAFAFA]">{image.symbol || "Chart"}</span>
      <span className="block text-[12px] text-[#FAFAFA]/55">{caption(image)}</span>
      <span className="block truncate font-digits text-[11.5px] text-[#FAFAFA]/45">
        {image.window_start && image.window_end ? `${image.window_start} → ${image.window_end}` : image.filename}
      </span>
    </button>
  );
}

export function DatasetSample({
  runId,
  onInspect,
}: {
  runId: string;
  onInspect: (filename: string) => void;
}) {
  const catalog = useImagePage(runId, 0, 1, null, null);
  const labels = catalog.page?.labels ?? [];
  const split = labels.length > 1;
  const perLabel = Math.floor(SAMPLE / labels.length) || SAMPLE;
  const labelA = useImagePage(runId, 0, split ? perLabel : SAMPLE, split ? labels[0] : null, null);
  const labelB = useImagePage(runId, 0, split ? SAMPLE - perLabel : 0, split ? labels[1] : null, null);
  const loading = catalog.loading || (split && (labelA.loading || labelB.loading));
  const error = catalog.error || labelA.error || labelB.error;
  const images = split ? [...(labelA.page?.images ?? []), ...(labelB.page?.images ?? [])] : (labelA.page?.images ?? catalog.page?.images ?? []);
  const total = catalog.page?.total ?? 0;

  if (loading && images.length === 0) return <p className="text-[13px] text-[#FAFAFA]/55">Loading a sample of the recorded charts…</p>;
  if (error) return <WarningNote>{error} The ZIP download is still available.</WarningNote>;
  if (!loading && total === 0) return <p className="text-[13px] text-[#FAFAFA]/55">This archive has no chart images.</p>;
  const note = split
    ? `${images.length.toLocaleString()} of ${total.toLocaleString()} charts, with both recorded labels. This is a sample, not the whole dataset.`
    : `${images.length.toLocaleString()} of ${total.toLocaleString()} charts. These are original images from the archive, not the whole dataset.`;
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">Sample of the recorded dataset</h2>
          <p className="mt-1 text-[13px] text-[#FAFAFA]/55">{note}</p>
        </div>
        <button type="button" onClick={() => onInspect(images[0]?.filename || "")} className="text-[13px] text-[#FAFAFA] underline-offset-2 hover:underline">
          Inspect the dataset
        </button>
      </div>
      <BalancedRows min={150} gap={8} max={5}>
        {images.map((image) => (
          <ChartButton key={image.filename} runId={runId} image={image} selected={false} onSelect={onInspect} />
        ))}
      </BalancedRows>
    </section>
  );
}

export function DatasetBrowser({
  runId,
  selected,
  onSelect,
}: {
  runId: string;
  selected: string | null;
  onSelect: (filename: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [label, setLabel] = useState<string | null>(null);
  const [symbol, setSymbol] = useState<string | null>(null);
  const [pixels, setPixels] = useState<{ width: number; height: number } | null>(null);
  const { page, error, loading } = useImagePage(runId, offset, PAGE, label, symbol);
  const current = page?.images.find((image) => image.filename === selected) ?? null;

  useEffect(() => {
    if (!page?.images.length) return;
    if (!selected || !page.images.some((image) => image.filename === selected)) {
      onSelect(page.images[0].filename);
    }
  }, [page, selected, onSelect]);

  useEffect(() => {
    setPixels(null);
  }, [selected]);

  const start = page && page.total > 0 ? page.offset + 1 : 0;
  const end = page ? page.offset + page.images.length : 0;
  const detail = current;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <FilterGroup
            label="Label"
            value={label}
            options={[["", "All"], ...(page?.labels ?? []).map((item) => [item, `Label ${item}`] as const)]}
            onChange={(value) => {
              setLabel(value || null);
              setOffset(0);
            }}
          />
          {(page?.symbols.length ?? 0) > 1 ? (
            <FilterGroup
              label="Instrument"
              value={symbol}
              options={[["", "All"], ...(page?.symbols ?? []).map((item) => [item, item] as const)]}
              onChange={(value) => {
                setSymbol(value || null);
                setOffset(0);
              }}
            />
          ) : null}
        </div>
        <p className="font-digits text-[12.5px] tabular-nums text-[#FAFAFA]/55">
          {loading && !page ? "Loading…" : page ? `${start.toLocaleString()}–${end.toLocaleString()} of ${page.total.toLocaleString()}` : ""}
        </p>
      </div>
      {error ? <WarningNote>{error} The ZIP download is still available.</WarningNote> : null}
      {page && page.total === 0 ? <p className="text-[13px] text-[#FAFAFA]/55">No recorded charts match this filter.</p> : null}
      {page && page.images.length ? (
        <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1.7fr)_minmax(260px,0.85fr)]">
          <BalancedRows min={148} gap={8} max={4}>
            {page.images.map((image) => (
              <ChartButton key={image.filename} runId={runId} image={image} selected={image.filename === selected} onSelect={onSelect} />
            ))}
          </BalancedRows>
          <aside className={`${workspaceSurface} p-3 xl:sticky xl:top-3`}>
            <h2 className="text-[13px] font-medium">Selected chart</h2>
            {detail ? (
              <div className="mt-3 flex items-start gap-4 xl:block">
                <div className="w-full max-w-[280px] shrink-0 xl:max-w-none">
                  <RecordedChart
                    runId={runId}
                    filename={detail.filename}
                    alt={detail.filename}
                    onMeasure={setPixels}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="break-all font-digits text-[12px] text-[#FAFAFA]/75 xl:mt-3">{detail.filename}</p>
                  <div className="mt-3">
                    <KeyValueGrid
                      cols={2}
                      rows={[
                        ["Instrument", detail.symbol || "—"],
                        ["Label", detail.label || "—"],
                        ["Window start", detail.window_start || "—"],
                        ["Window end", detail.window_end || "—"],
                        ["Dimensions", pixels ? `${pixels.width} × ${pixels.height}` : "—"],
                      ]}
                    />
                  </div>
                  <p className="mt-3 text-[12px] leading-relaxed text-[#FAFAFA]/45">
                    {detail.parsed_from_filename
                      ? "Instrument, label and window are read from the filename. Dimensions are read from the image file."
                      : "This name does not match the generator’s chart-name pattern. Dimensions are read from the image file when it loads."}
                  </p>
                </div>
              </div>
            ) : (
              <p className="mt-3 text-[13px] text-[#FAFAFA]/55">Select a chart.</p>
            )}
          </aside>
        </div>
      ) : null}
      {page && page.total > page.limit ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={offset <= 0}
            onClick={() => setOffset((value) => Math.max(0, value - PAGE))}
            className="rounded-full border border-[#2E2E2E] px-3 py-1 text-[13px] text-[#FAFAFA]/80 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={end >= page.total}
            onClick={() => setOffset((value) => value + PAGE)}
            className="rounded-full border border-[#2E2E2E] px-3 py-1 text-[13px] text-[#FAFAFA]/80 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}

function FilterGroup({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string | null;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-[#2E2E2E] bg-[#141414] p-0.5">
      {options.map(([id, text]) => (
        <button
          key={id || "all"}
          type="button"
          role="radio"
          aria-checked={(value ?? "") === id}
          onClick={() => onChange(id)}
          className={`rounded-md px-2.5 py-1 text-[12.5px] ${(value ?? "") === id ? "bg-[#FAFAFA] text-black" : "text-[#FAFAFA]/60 hover:text-[#FAFAFA]"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
