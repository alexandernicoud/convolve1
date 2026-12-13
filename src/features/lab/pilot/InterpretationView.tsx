import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { fmtNum, fmtPct, fmtPp, MISSING } from "@/lib/viz/format";
import { labApi, type EncodedMap, type ExplainResult, type LabImage, type Method } from "@/features/lab/api";
import { LayerSelect, ProbBars, Select, useLab } from "@/features/lab/components";
import { METHOD_GUIDE } from "@/features/lab/ImageExplorer";
import { BackdropToggle, ChartBackdropCtx, MapCanvas, MapScale, useAuthedObjectUrl, type ChartBackdrop, type Palette, type Rect } from "@/features/lab/maps";
import { KeyValueGrid, WarningNote, fieldClass } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";

const METHODS: { id: Method; label: string }[] = [
  { id: "gradcam", label: "Grad-CAM" },
  { id: "saliency", label: "Saliency" },
  { id: "smoothgrad", label: "SmoothGrad" },
  { id: "occlusion", label: "Occlusion" },
  { id: "activations", label: "Feature maps" },
];

const REGIONS: { id: string; label: string; rect: Rect }[] = [
  { id: "time:oldest", label: "Oldest third", rect: [0, 0, 1 / 3, 1] },
  { id: "time:middle", label: "Middle third", rect: [1 / 3, 0, 2 / 3, 1] },
  { id: "time:recent", label: "Most recent third", rect: [2 / 3, 0, 1, 1] },
  { id: "price:upper", label: "Upper price third", rect: [0, 0, 1, 1 / 3] },
  { id: "price:middle", label: "Middle price band", rect: [0, 1 / 3, 1, 2 / 3] },
  { id: "price:lower", label: "Lower price third", rect: [0, 2 / 3, 1, 1] },
];

function paletteFor(method: Method): Palette {
  if (method === "occlusion") return "diverging";
  if (method === "saliency" || method === "smoothgrad") return "heat";
  return "sequential";
}

function useExplain(imageId: string | null, method: Method, target: string, layer: string) {
  const { ref } = useLab();
  const [res, setRes] = useState<ExplainResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!imageId) return;
    let alive = true;
    setLoading(true);
    setErr(null);
    labApi
      .explain(ref, { image_id: imageId, target, layer, methods: [method], top_channels: method === "activations" ? 16 : undefined })
      .then((r) => alive && setRes(r))
      .catch((e) => alive && (setRes(null), setErr(e instanceof Error ? e.message : "Could not compute the map")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [ref, imageId, method, target, layer]);

  return { res, err, loading };
}

export function InterpretationView({
  imageId,
  onSelect,
  method,
  onMethod,
}: {
  imageId: string | null;
  onSelect: (id: string) => void;
  method: Method;
  onMethod: (method: Method) => void;
}) {
  const { ref, context } = useLab();
  const [target, setTarget] = useState("predicted");
  const [layer, setLayer] = useState(context.model.default_layer);
  const [compare, setCompare] = useState(false);
  const [other, setOther] = useState<Method>(method === "saliency" ? "gradcam" : "saliency");
  const [opacity, setOpacity] = useState(0.7);
  const [thirds, setThirds] = useState(false);
  const [backdrop, setBackdrop] = useState<ChartBackdrop>("dark");
  const primary = useExplain(imageId, method, target, layer);
  const secondary = useExplain(compare ? imageId : null, other, target, layer);
  const noConv = context.model.conv_layers.length === 0;

  return (
    <ChartBackdropCtx.Provider value={backdrop}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Interpretation method">
            {METHODS.map((item) => {
              const disabled = noConv && (item.id === "gradcam" || item.id === "activations");
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={method === item.id}
                  disabled={disabled}
                  title={METHOD_GUIDE[item.id].what}
                  onClick={() => onMethod(item.id)}
                  className={`rounded-full border px-3 py-1 text-[13px] disabled:opacity-40 ${method === item.id ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/60"}`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <WorkspaceInfo label={`About ${METHODS.find((m) => m.id === method)?.label ?? "this method"}`}>
            <p>{METHOD_GUIDE[method].what}</p>
            <p className="mt-2">{METHOD_GUIDE[method].read}</p>
          </WorkspaceInfo>
          <label className="text-[12.5px] text-[#FAFAFA]/55">
            Class
            <span className="ml-2 inline-block w-40">
              <Select
                value={target}
                onChange={setTarget}
                options={[{ value: "predicted", label: "Predicted class" }, ...Array.from({ length: context.model.n_classes }, (_, c) => ({ value: String(c), label: `Label ${c}` }))]}
              />
            </span>
          </label>
          {method === "gradcam" || method === "activations" || (compare && (other === "gradcam" || other === "activations")) ? (
            <label className="text-[12.5px] text-[#FAFAFA]/55">
              Layer
              <span className="ml-2 inline-block w-72 max-w-full" title={layer}><LayerSelect value={layer} onChange={setLayer} /></span>
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-[12.5px] text-[#FAFAFA]/55">
            Overlay
            <input type="range" min={0} max={1} step={0.05} value={opacity} aria-label="Overlay opacity" onChange={(e) => setOpacity(Number(e.target.value))} className="w-24 accent-[#FAFAFA]" />
            <span className="w-8 font-digits tabular-nums">{Math.round(opacity * 100)}%</span>
          </label>
          <label className="flex items-center gap-2 text-[12.5px] text-[#FAFAFA]/55">
            <input type="checkbox" checked={thirds} onChange={(e) => setThirds(e.target.checked)} className="accent-[#FAFAFA]" />
            Thirds
          </label>
          <label className="flex items-center gap-2 text-[12.5px] text-[#FAFAFA]/55">
            <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} className="accent-[#FAFAFA]" />
            Compare
          </label>
          {compare ? (
            <span className="inline-block w-40">
              <Select value={other} onChange={(v) => setOther(v as Method)} options={METHODS.filter((m) => m.id !== method).map((m) => ({ value: m.id, label: m.label }))} />
            </span>
          ) : null}
          <BackdropToggle value={backdrop} onChange={setBackdrop} />
        </div>

        {noConv ? <WarningNote>This model reports no convolutional layer, so Grad-CAM and feature maps are unavailable. Saliency, SmoothGrad and occlusion remain.</WarningNote> : null}

        <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_272px]">
          <div className="min-w-0 space-y-3">
            {imageId ? (
              <Comparison
                imageId={imageId}
                method={method}
                other={compare ? other : null}
                primary={primary}
                secondary={secondary}
                opacity={opacity}
                thirds={thirds}
                backdrop={backdrop}
              />
            ) : (
              <p className="rounded-xl border border-[#2E2E2E] px-4 py-8 text-center text-[13px] text-[#FAFAFA]/55">Select a chart. Maps are computed for that chart only, on the {context.model.input_size.join(" × ")} input.</p>
            )}
            <SampleStrip selected={imageId} onSelect={onSelect} />
          </div>
          <aside className={`${workspaceSurface} p-3`}>
            <SampleDetail res={primary.res} error={primary.err} loading={primary.loading} method={method} target={target} />
            {imageId ? <MaskBlock imageId={imageId} /> : null}
          </aside>
        </div>
      </div>
    </ChartBackdropCtx.Provider>
  );
}

function Comparison({
  imageId,
  method,
  other,
  primary,
  secondary,
  opacity,
  thirds,
  backdrop,
}: {
  imageId: string;
  method: Method;
  other: Method | null;
  primary: ReturnType<typeof useExplain>;
  secondary: ReturnType<typeof useExplain>;
  opacity: number;
  thirds: boolean;
  backdrop: ChartBackdrop;
}) {
  const { ref } = useLab();
  const base = useAuthedObjectUrl(useMemo(() => labApi.imagePath(ref, imageId, backdrop === "dark"), [ref, imageId, backdrop]));
  const map = method === "activations" ? null : primary.res?.maps[method] ?? null;
  const otherMap = other && other !== "activations" ? secondary.res?.maps[other] ?? null : null;
  const surface = backdrop === "model" ? "light" : "dark";

  return (
    <div className="space-y-2">
      <div className={`mx-auto grid w-full items-start gap-3 ${other ? "max-w-[calc((100dvh-33rem)*3)] md:grid-cols-3" : "max-w-[calc((100dvh-33rem)*2)] md:grid-cols-2"}`}>
        <figure className="min-w-0">
          <MapCanvas base={base} thirds={thirds} label="Model input" />
          <figcaption className="mt-1.5 text-[12px] text-[#FAFAFA]/50">Model input</figcaption>
        </figure>
        {method === "activations" ? (
          <div className="md:col-span-1">
            <FeatureGrid res={primary.res} loading={primary.loading} />
          </div>
        ) : (
          <MapFigure title={METHODS.find((m) => m.id === method)?.label ?? method} base={base} map={map} method={method} opacity={opacity} thirds={thirds} loading={primary.loading} surface={surface} />
        )}
        {other ? (
          other === "activations" ? (
            <FeatureGrid res={secondary.res} loading={secondary.loading} />
          ) : (
            <MapFigure title={METHODS.find((m) => m.id === other)?.label ?? other} base={base} map={otherMap} method={other} opacity={opacity} thirds={thirds} loading={secondary.loading} surface={surface} />
          )
        ) : null}
      </div>
      {other && map && otherMap ? (
        <p className="text-[12px] text-[#FAFAFA]/45">Each map uses its own recorded range ({map.normalization}; {otherMap.normalization}). Equal colours are not equal absolute values.</p>
      ) : null}
      {primary.err ? <p className="text-[13px] text-[#FCA5A5]">{primary.err}</p> : null}
      {map?.all_zero ? <WarningNote>No positive Grad-CAM evidence for this class at this layer. The map is all zero, not missing.</WarningNote> : null}
      {primary.res?.notes[method] ? <p className="text-[12.5px] leading-relaxed text-[#FAFAFA]/50">{primary.res.notes[method]}</p> : null}
    </div>
  );
}

function MapFigure({
  title,
  base,
  map,
  method,
  opacity,
  thirds,
  loading,
  surface,
}: {
  title: string;
  base: string | null;
  map: EncodedMap | null;
  method: Method;
  opacity: number;
  thirds: boolean;
  loading: boolean;
  surface: "light" | "dark";
}) {
  return (
    <figure className="relative min-w-0">
      <MapCanvas base={base} map={map} palette={paletteFor(method)} opacity={opacity} thirds={thirds} label={`${title} overlay`} />
      {loading ? (
        <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/30">
          <Loader2 className="h-5 w-5 animate-spin text-white/80" />
        </div>
      ) : null}
      <figcaption className="mt-1.5 space-y-1">
        <p className="text-[12px] text-[#FAFAFA]/50">{title}</p>
        {map ? (
          <MapScale
            surface={surface}
            palette={paletteFor(method)}
            min={map.min}
            max={map.max}
            format={(v) => (method === "occlusion" ? fmtPp(v, 2) : fmtNum(v, Math.abs(map.max) < 0.01 ? 5 : 3))}
            lowLabel={method === "occlusion" ? "lowers output" : undefined}
            highLabel={method === "occlusion" ? "raises output" : undefined}
            note={map.normalization}
          />
        ) : null}
      </figcaption>
    </figure>
  );
}

function FeatureGrid({ res, loading }: { res: ExplainResult | null; loading: boolean }) {
  const act = res?.maps.activations;
  if (!act) return <p className="flex aspect-square items-center justify-center text-[13px] text-[#FAFAFA]/45">{loading ? "Computing feature maps…" : "No feature maps."}</p>;
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-4 gap-1.5">
        {act.channels.map((channel) => (
          <div key={channel.channel} className="min-w-0">
            <MapCanvas map={channel.map} palette="gray" background="#000" label={`Channel ${channel.channel}`} />
            <p className="mt-0.5 font-digits text-[11px] text-[#FAFAFA]/45">ch {channel.channel}</p>
          </div>
        ))}
      </div>
      <p className="text-[12px] text-[#FAFAFA]/45">
        {act.active_channels} of {act.layer_shape[2]} channels active · {act.normalization}
      </p>
    </div>
  );
}

function SampleDetail({ res, error, loading, method, target }: { res: ExplainResult | null; error: string | null; loading: boolean; method: Method; target: string }) {
  const img = res?.image;
  const map = method !== "activations" ? res?.maps[method] : null;
  if (error) return <p className="text-[13px] text-[#FCA5A5]">{error}</p>;
  if (!res) return <p className="text-[13px] text-[#FAFAFA]/50">{loading ? "Computing this chart…" : "Select a chart."}</p>;
  const split = img?.split === "validation" ? "Validation" : img?.split === "training" ? "Training" : "—";
  return (
    <div className="space-y-3">
      <h2 className="text-[13px] font-medium">This chart</h2>
      <p className="truncate font-digits text-[12px] text-[#FAFAFA]/70" title={img?.id}>{img?.id}</p>
      <ProbBars probs={res.probabilities} predicted={res.predicted_class} target={res.target_class} label={img?.label} />
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
        {(
          [
            ["Instrument", img?.symbol ?? "—"],
            ["Label", img?.label == null ? "—" : String(img.label)],
            ["Predicted", String(res.predicted_class)],
            ["Target", target === "predicted" ? `Predicted (${res.target_class})` : target],
            ["Window", img?.start && img?.end ? `${img.start} → ${img.end}` : "—"],
            ["Split", split],
            ["Method", METHODS.find((m) => m.id === method)?.label ?? method],
            ["Layer", method === "gradcam" || method === "activations" ? res.layer : "—"],
            ["Input", res.identity.input_size.join(" × ")],
            ["On candles", map && "foreground_share" in map && map.foreground_share != null ? fmtPct(map.foreground_share) : "—"],
          ] as [string, string][]
        ).map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-[12px] text-[#FAFAFA]/45">{k}</dt>
            <dd className="mt-0.5 break-words font-digits text-[13px] leading-snug text-[#FAFAFA]/85">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[12px] leading-relaxed text-[#FAFAFA]/45">
        Output values are the model’s scores, not calibrated probabilities. The label is the filename target, not a market outcome measured here. Attribution is not causality.
      </p>
      {img?.label == null ? <p className="text-[12px] text-[#FAFAFA]/45">No label is recorded for this file.</p> : null}
      {split === "—" ? <p className="text-[12px] text-[#FAFAFA]/45">Split membership is {MISSING} for this chart.</p> : null}
    </div>
  );
}

function SampleStrip({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const { ref, context } = useLab();
  const [label, setLabel] = useState<number | null>(null);
  const [symbol, setSymbol] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ total: number; items: LabImage[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const limit = 8;
  const symbols = context.dataset?.symbols ?? [];

  useEffect(() => setOffset(0), [label, symbol, q]);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    labApi
      .images(ref, { label, symbol: symbol || null, q: q || undefined, offset, limit, predict: false })
      .then((d) => alive && (setData(d), setErr(null)))
      .catch((e) => alive && setErr(e instanceof Error ? e.message : "Could not list charts"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [ref, label, symbol, q, offset]);

  useEffect(() => {
    if (!selected && data?.items[0]) onSelect(data.items[0].id);
  }, [selected, data, onSelect]);

  const start = data && data.total > 0 ? offset + 1 : 0;
  const end = data ? offset + data.items.length : 0;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setLabel(null)} className={`rounded-full border px-2.5 py-1 text-[12.5px] ${label == null ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55"}`}>
          All
        </button>
        {Array.from({ length: context.model.n_classes }, (_, c) => (
          <button key={c} type="button" onClick={() => setLabel(c)} className={`rounded-full border px-2.5 py-1 text-[12.5px] ${label === c ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55"}`}>
            Label {c}
          </button>
        ))}
        {symbols.length > 1 ? (
          <select className={fieldClass} value={symbol} onChange={(e) => setSymbol(e.target.value)} aria-label="Instrument">
            <option value="">All instruments</option>
            {symbols.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                {item.symbol}
              </option>
            ))}
          </select>
        ) : null}
        <input className={`${fieldClass} max-w-[14rem]`} placeholder="Filename" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filename" />
        <span className="ml-auto font-digits text-[12px] text-[#FAFAFA]/45">
          {loading && !data ? "Loading…" : data ? `${start.toLocaleString()}–${end.toLocaleString()} of ${data.total.toLocaleString()}` : ""}
        </span>
      </div>
      {err ? <p className="text-[13px] text-[#FCA5A5]">{err}</p> : null}
      {data && data.total === 0 ? <p className="text-[13px] text-[#FAFAFA]/55">No charts match this filter.</p> : null}
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
        {(data?.items ?? []).map((image) => (
          <StripThumb key={image.id} image={image} selected={image.id === selected} onSelect={onSelect} />
        ))}
      </div>
      {data && data.total > limit ? (
        <div className="flex gap-2">
          <button type="button" disabled={offset <= 0} onClick={() => setOffset((v) => Math.max(0, v - limit))} className="inline-flex items-center gap-1 rounded-full border border-[#2E2E2E] px-3 py-1 text-[12.5px] disabled:opacity-40">
            <ChevronLeft className="h-3.5 w-3.5" /> Previous
          </button>
          <button type="button" disabled={end >= data.total} onClick={() => setOffset((v) => v + limit)} className="inline-flex items-center gap-1 rounded-full border border-[#2E2E2E] px-3 py-1 text-[12.5px] disabled:opacity-40">
            Next <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function StripThumb({ image, selected, onSelect }: { image: LabImage; selected: boolean; onSelect: (id: string) => void }) {
  const { ref } = useLab();
  const url = useAuthedObjectUrl(useMemo(() => labApi.imagePath(ref, image.id, true), [ref, image.id]));
  return (
    <button type="button" onClick={() => onSelect(image.id)} className={`min-w-0 rounded-lg p-1 text-left ${selected ? "ring-1 ring-[#FAFAFA]/70" : ""}`}>
      {url ? <MapCanvas base={url} label={image.id} /> : <div className="aspect-square rounded-md border border-[#2E2E2E]" />}
      <span className="mt-1 block truncate text-[11px] text-[#FAFAFA]/55">{image.symbol || "Chart"} · {image.label == null ? "—" : `L${image.label}`}</span>
    </button>
  );
}

function MaskBlock({ imageId }: { imageId: string }) {
  const { ref, context } = useLab();
  const [region, setRegion] = useState(REGIONS[2].id);
  const [baseline, setBaseline] = useState<"white" | "black" | "blur">("white");
  const [res, setRes] = useState<Awaited<ReturnType<typeof labApi.intervene>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rect = REGIONS.find((item) => item.id === region)!.rect;
  useEffect(() => setRes(null), [imageId, region, baseline]);

  return (
    <details className="mt-4 border-t border-[#2E2E2E] pt-3">
      <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/70">Mask a region</summary>
      <p className="mt-2 text-[12px] leading-relaxed text-[#FAFAFA]/45">One chart is an anecdote. Sample-level effects are the Sensitivity experiment.</p>
      <div className="mt-2 space-y-2">
        <Select value={region} onChange={setRegion} options={REGIONS.map((item) => ({ value: item.id, label: item.label }))} />
        <Select
          value={baseline}
          onChange={(v) => setBaseline(v as typeof baseline)}
          options={[
            { value: "white", label: "White background" },
            { value: "blur", label: "Blurred copy" },
            { value: "black", label: "Black" },
          ]}
        />
        <p className="text-[12px] text-[#FAFAFA]/40">{context.baselines[baseline]}</p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setErr(null);
            labApi
              .intervene(ref, { image_id: imageId, rect, baseline })
              .then(setRes)
              .catch((e) => setErr(e instanceof Error ? e.message : "Could not run the intervention"))
              .finally(() => setBusy(false));
          }}
          className="rounded-full border border-[#2E2E2E] px-3 py-1 text-[12.5px] disabled:opacity-40"
        >
          {busy ? "Running…" : "Mask and re-predict"}
        </button>
        {err ? <p className="text-[12.5px] text-[#FCA5A5]">{err}</p> : null}
        {res ? (
          <KeyValueGrid
            cols={2}
            rows={[
              ["Before", fmtPct(res.original[res.target_class], 2)],
              ["After", fmtPct(res.modified[res.target_class], 2)],
              ["Change", fmtPp(res.delta_target, 2)],
              ["Flipped", res.flipped ? "Yes" : "No"],
            ]}
          />
        ) : null}
      </div>
    </details>
  );
}
