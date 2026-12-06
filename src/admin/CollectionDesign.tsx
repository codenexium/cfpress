import { useState } from "react";
import { Sparkles } from "lucide-react";
import type { BlogListSettings, CollectionStyle, GallerySettings } from "../shared/collection";
import { COLLECTION_PRESETS, presetSettings } from "../shared/collection";
import { api, errorMessage } from "./api";
import { Button, Card, Field, Select, TextArea, TextInput, Toggle, useToast } from "./ui";

interface DesignResult {
  settings: CollectionStyle & Partial<BlogListSettings>;
  css: string;
  notes: string;
}

type Props =
  | {
      target: "gallery";
      value: GallerySettings;
      onChange: (value: GallerySettings) => void;
    }
  | {
      target: "blog-list";
      value: BlogListSettings;
      onChange: (value: BlogListSettings) => void;
    };

/**
 * Full design controls for galleries and the blog post list. The same fields
 * power the rendered CSS, so what the owner sees here is exactly what ships.
 */
export function CollectionDesign(props: Props) {
  const { notify } = useToast();
  const [aiPrompt, setAiPrompt] = useState(props.value.aiPrompt ?? "");
  const [aiBusy, setAiBusy] = useState(false);
  const value = props.value;

  function patch(patchValue: Partial<CollectionStyle>) {
    (props.onChange as (next: CollectionStyle) => void)({ ...value, ...patchValue });
  }

  function patchContent(patchValue: Partial<BlogListSettings>) {
    if (props.target !== "blog-list") return;
    (props.onChange as (next: BlogListSettings) => void)({ ...props.value, ...patchValue });
  }

  function applyPreset(key: string) {
    const preset = COLLECTION_PRESETS.find((entry) => entry.key === key);
    if (!preset) return;
    const next = presetSettings(preset);
    (props.onChange as (next: CollectionStyle) => void)({ ...value, ...next });
    notify(`${preset.label} applied`, "success");
  }

  async function generateStyle() {
    if (!aiPrompt.trim()) {
      notify("Describe the style you want first", "warning");
      return;
    }
    setAiBusy(true);
    try {
      const result = await api<DesignResult>("/api/admin/style/ai", {
        method: "POST",
        body: { target: props.target, prompt: aiPrompt.trim(), settings: value },
      });
      (props.onChange as (next: CollectionStyle) => void)(result.settings);
      if (result.notes) notify(result.notes, "success");
      else notify("Style generated", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setAiBusy(false);
    }
  }

  return (
    <>
      <Card title="Preset looks" description="Start from a known-good design, then fine-tune below.">
        <div className="row" style={{ flexWrap: "wrap", gap: "0.5rem" }}>
          {COLLECTION_PRESETS.map((preset) => (
            <Button key={preset.key} size="sm" variant="subtle" title={preset.description} onClick={() => applyPreset(preset.key)}>
              {preset.label}
            </Button>
          ))}
        </div>
      </Card>

      <Card title="AI style generator" description="Describe the look you want and let the AI fill in the design fields.">
        <Field label="Describe the design" hint="Example: warm editorial grid with overlay captions and tall images.">
          <TextArea value={aiPrompt} onChange={(event) => setAiPrompt(event.target.value)} rows={3} placeholder="Describe the style you want…" />
        </Field>
        <div className="form-actions" style={{ justifyContent: "flex-start" }}>
          <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => void generateStyle()} disabled={aiBusy}>
            {aiBusy ? "Generating…" : "Generate style"}
          </Button>
        </div>
      </Card>

      <Card title="Layout" description="Choose how items are arranged. Every layout is applied on the live site.">
        <div className="form-grid">
          <Field label="Layout">
            <Select value={value.layout} onChange={(event) => patch({ layout: event.target.value as CollectionStyle["layout"] })}>
              <option value="grid">Grid</option>
              <option value="masonry">Masonry</option>
              <option value="carousel">Carousel</option>
              <option value="list">List</option>
              <option value="justified">Justified</option>
              <option value="mosaic">Mosaic</option>
            </Select>
          </Field>
          <Field label="Columns" hint="1–6. Used as the desktop column count.">
            <TextInput
              type="number"
              min={1}
              max={6}
              value={value.columns}
              onChange={(event) => patch({ columns: Math.max(1, Math.min(6, Number(event.target.value) || 1)) })}
            />
          </Field>
          <Field label="Gap" hint="Any CSS length, e.g. 1rem or 16px.">
            <TextInput value={value.gap} onChange={(event) => patch({ gap: event.target.value })} />
          </Field>
          <Field label="Aspect ratio">
            <Select value={value.aspectRatio} onChange={(event) => patch({ aspectRatio: event.target.value as CollectionStyle["aspectRatio"] })}>
              <option value="auto">Auto (image shape)</option>
              <option value="1/1">Square 1:1</option>
              <option value="4/3">Landscape 4:3</option>
              <option value="3/2">Landscape 3:2</option>
              <option value="16/9">Wide 16:9</option>
              <option value="9/16">Portrait 9:16</option>
            </Select>
          </Field>
          <Field label="Image fit">
            <Select value={value.imageFit} onChange={(event) => patch({ imageFit: event.target.value as CollectionStyle["imageFit"] })}>
              <option value="cover">Cover (crop to fill)</option>
              <option value="contain">Contain (show whole image)</option>
            </Select>
          </Field>
          <Field label="Corner radius" hint="Any CSS length. Empty uses the site radius.">
            <TextInput value={value.radius} onChange={(event) => patch({ radius: event.target.value })} placeholder="1rem" />
          </Field>
        </div>
      </Card>

      <Card title="Captions & interaction">
        <div className="form-grid">
          <Field label="Captions">
            <Select value={value.captions} onChange={(event) => patch({ captions: event.target.value as CollectionStyle["captions"] })}>
              <option value="below">Below image</option>
              <option value="overlay">Overlay on image</option>
              <option value="none">Hidden</option>
            </Select>
          </Field>
          <Field label="Hover effect">
            <Select value={value.hover} onChange={(event) => patch({ hover: event.target.value as CollectionStyle["hover"] })}>
              <option value="none">None</option>
              <option value="zoom">Zoom image</option>
              <option value="lift">Lift card</option>
              <option value="fade">Fade image</option>
            </Select>
          </Field>
          <Field label="Click action">
            <Select value={value.imageAction} onChange={(event) => patch({ imageAction: event.target.value as CollectionStyle["imageAction"] })}>
              <option value="none">Do nothing</option>
              <option value="lightbox">Open lightbox</option>
              <option value="file">Open full image</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card title="Custom CSS" description="Scoped to this collection. Use & as the collection root selector.">
        <TextArea
          value={value.customCss}
          onChange={(event) => patch({ customCss: event.target.value })}
          rows={10}
          spellCheck={false}
          className="code"
          placeholder={"& .cf-frame{border-radius:2rem}\n& .cf-caption{letter-spacing:.08em;text-transform:uppercase}"}
        />
      </Card>

      {props.target === "blog-list" ? (
        <Card title="Post list content">
          <Field label="Heading">
            <TextInput value={props.value.heading} onChange={(event) => patchContent({ heading: event.target.value })} />
          </Field>
          <div className="form-grid">
            <Field label="Maximum posts" hint="1–24">
              <TextInput
                type="number"
                min={1}
                max={24}
                value={props.value.limit}
                onChange={(event) => patchContent({ limit: Math.max(1, Math.min(24, Number(event.target.value) || 1)) })}
              />
            </Field>
            <Field label="Empty state text">
              <TextInput value={props.value.emptyText} onChange={(event) => patchContent({ emptyText: event.target.value })} />
            </Field>
          </div>
          <div className="stack" style={{ gap: "0.25rem" }}>
            <Toggle label="Show heading" checked={props.value.showHeading} onChange={(checked) => patchContent({ showHeading: checked })} />
            <Toggle label="Show cover image" checked={props.value.showImage} onChange={(checked) => patchContent({ showImage: checked })} />
            <Toggle label="Show excerpt" checked={props.value.showExcerpt} onChange={(checked) => patchContent({ showExcerpt: checked })} />
            <Toggle label="Show date" checked={props.value.showDate} onChange={(checked) => patchContent({ showDate: checked })} />
            <Toggle label="Show category" checked={props.value.showCategory} onChange={(checked) => patchContent({ showCategory: checked })} />
            <Toggle label="Show read-more link" checked={props.value.showReadMore} onChange={(checked) => patchContent({ showReadMore: checked })} />
          </div>
        </Card>
      ) : null}
    </>
  );
}
