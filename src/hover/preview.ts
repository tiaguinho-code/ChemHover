import { Notice, sanitizeHTMLToDom } from "obsidian";
import {
  ChemicalArtworkPreference,
  ChemicalRecord,
} from "../database/cache";
import { ChemicalResolver } from "../pubchem/resolver";
import { RDKitRenderer } from "../renderer/rdkit-renderer";
import {
  WikipediaStructureImage,
  WikipediaStructureResolver,
} from "../wikipedia/structure-resolver";

type ChemicalArtwork =
  | {
      source: "wikipedia";
      images: WikipediaStructureImage[];
      index: number;
    }
  | { source: "rdkit"; svg: string; images?: WikipediaStructureImage[] };

export class ChemicalPreview {
  private tooltip?: HTMLElement;
  private tooltipResizeObserver?: ResizeObserver;
  private hideTimer?: number;
  private hoverTarget?: HTMLElement;
  private pinned = false;
  private launcherPreview = false;
  private launcherMoved = false;
  private launcherName?: string;
  private imageNavigation?: {
    tooltip: HTMLElement;
    record: ChemicalRecord;
    images: WikipediaStructureImage[];
    index: number;
  };
  private readonly handleResize = (): void => {
    if (this.tooltip) this.reposition(this.tooltip);
  };

  private readonly handleKeydown = (event: KeyboardEvent): void => {
    if (this.launcherPreview && event.key === "Escape") {
      if (document.querySelector(".modal-container")) return;
      event.preventDefault();
      event.stopPropagation();
      this.removeTooltip();
      return;
    }

    if (
      this.launcherPreview &&
      this.tooltip &&
      event.target instanceof HTMLElement &&
      event.target.closest(".chemhover-drag-handle") &&
      ["ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp"].includes(event.key)
    ) {
      const bounds = this.tooltip.getBoundingClientRect();
      const step = event.shiftKey ? 40 : 20;
      const offsets: Record<string, [number, number]> = {
        ArrowDown: [0, step],
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
      };
      const [left, top] = offsets[event.key];
      this.launcherMoved = true;
      this.placeWithinViewport(this.tooltip, bounds.left + left, bounds.top + top);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const navigation = this.imageNavigation;
    if (
      !navigation ||
      navigation.images.length < 2 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (!navigation.tooltip.matches(":hover") && !this.hoverTarget?.matches(":hover"))
    ) {
      return;
    }

    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest("input, textarea, select, [contenteditable='true']")
    ) {
      return;
    }

    if (event.key === "ArrowLeft") {
      this.navigateImage(-1);
    } else if (event.key === "ArrowRight") {
      this.navigateImage(1);
    } else {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  };

  private readonly handleDocumentClick = (event: MouseEvent): void => {
    const target = event.target;
    if (
      this.launcherPreview &&
      target instanceof Element &&
      target.closest(".modal-container")
    ) {
      return;
    }

    if (
      !(target instanceof Node) ||
      this.tooltip?.contains(target) ||
      this.hoverTarget?.contains(target)
    ) {
      return;
    }

    this.removeTooltip();
  };

  constructor(
    private readonly resolver: ChemicalResolver,
    private readonly renderer: RDKitRenderer,
    private readonly wikipedia = new WikipediaStructureResolver(),
  ) {}

  destroy(): void {
    window.clearTimeout(this.hideTimer);
    this.removeTooltip();
  }

  show(target: HTMLElement, name: string): void {
    if (this.pinned) return;
    this.createTooltip(target, name, false);
  }

  showLauncherPreview(name: string): void {
    this.createTooltip(undefined, name, true);
  }

  private createTooltip(
    target: HTMLElement | undefined,
    name: string,
    launcherPreview: boolean,
  ): void {
    window.clearTimeout(this.hideTimer);
    this.removeTooltip();
    const tooltip = document.body.createDiv({
      cls: "chemhover-tooltip",
      attr: { role: "tooltip" },
    });
    tooltip.addEventListener("pointerenter", () => window.clearTimeout(this.hideTimer));
    tooltip.addEventListener("pointerleave", () => this.scheduleHide());
    this.tooltip = tooltip;
    this.hoverTarget = target;
    this.pinned = launcherPreview;
    this.launcherPreview = launcherPreview;
    this.launcherMoved = false;
    this.launcherName = launcherPreview ? name : undefined;
    if (launcherPreview) {
      this.addDragHandle(tooltip, name);
      tooltip.createDiv({ text: "Looking up chemical…" });
    } else {
      tooltip.textContent = "Looking up chemical…";
    }
    this.tooltipResizeObserver = new ResizeObserver(() => this.reposition(tooltip));
    this.tooltipResizeObserver.observe(tooltip);
    document.addEventListener("keydown", this.handleKeydown, true);
    if (launcherPreview) {
      document.addEventListener("click", this.handleDocumentClick, true);
    }
    window.addEventListener("resize", this.handleResize);
    this.reposition(tooltip);
    void this.loadPreview(tooltip, name);
  }

  pin(target: HTMLElement, name: string): void {
    if (this.tooltip && this.hoverTarget === target) {
      window.clearTimeout(this.hideTimer);
    } else {
      if (this.pinned) this.removeTooltip();
      this.show(target, name);
    }

    this.pinned = true;
    document.addEventListener("click", this.handleDocumentClick, true);
  }

  scheduleHide(): void {
    if (this.pinned) return;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.removeTooltip(), 160);
  }

  private async loadPreview(tooltip: HTMLElement, name: string): Promise<void> {
    let record: ChemicalRecord | null;
    try {
      record = await this.resolver.resolve(name);
    } catch (error) {
      console.error("ChemHover could not resolve the chemical preview.", error);
      this.showMessage(
        tooltip,
        error instanceof Error ? error.message : "The chemical preview could not be loaded.",
      );
      return;
    }
    if (!record) {
      this.showMessage(tooltip, "No chemical selected or no PubChem match was found.");
      return;
    }

    let images: WikipediaStructureImage[] = [];
    try {
      images = await this.wikipedia.resolve(name);
    } catch (error) {
      console.warn("ChemHover could not look up a Wikipedia structure image; using RDKit.", error);
    }
    if (!tooltip.isConnected) return;

    if (record.artworkPreference?.source === "rdkit") {
      await this.showRdkitFallback(tooltip, record, images);
      return;
    }

    if (images.length) {
      const selectedTitle = record.artworkPreference?.fileTitle;
      const selectedIndex = selectedTitle
        ? images.findIndex((image) => image.fileTitle === selectedTitle)
        : -1;
      this.showRecord(tooltip, record, {
        source: "wikipedia",
        images,
        index: selectedIndex >= 0 ? selectedIndex : 0,
      });
      return;
    }
    await this.showRdkitFallback(tooltip, record);
  }

  private showRecord(
    tooltip: HTMLElement,
    record: ChemicalRecord,
    artwork: ChemicalArtwork,
    detailsOpen = false,
  ): void {
    tooltip.replaceChildren();
    this.addDragHandle(tooltip, record.name);
    const structure = tooltip.createDiv({ cls: "chemhover-structure" });
    if (artwork.source === "wikipedia") {
      this.imageNavigation = {
        tooltip,
        record,
        images: artwork.images,
        index: artwork.index,
      };
      const currentImage = artwork.images[artwork.index];
      const image = structure.createEl("img", {
        attr: {
          src: currentImage.imageUrl,
          alt: `${record.name} structure (${currentImage.fileTitle})`,
        },
      });
      image.addEventListener(
        "error",
        () => {
          if (!tooltip.isConnected) return;
          console.warn("ChemHover could not load the Wikipedia image; using RDKit.");
          const remaining = artwork.images.filter((_, index) => index !== artwork.index);
          if (remaining.length) {
            this.showRecord(tooltip, record, {
              source: "wikipedia",
              images: remaining,
              index: Math.min(artwork.index, remaining.length - 1),
            }, this.areDetailsExpanded(tooltip));
          } else {
            void this.showRdkitFallback(tooltip, record);
          }
        },
        { once: true },
      );
      image.addEventListener("load", () => this.reposition(tooltip), { once: true });
    } else {
      structure.append(sanitizeHTMLToDom(artwork.svg));
      this.imageNavigation = undefined;
    }

    const detailsPanel = tooltip.createEl("details", { cls: "chemhover-collapsible" });
    detailsPanel.open = detailsOpen;
    detailsPanel.addEventListener("toggle", () => this.reposition(tooltip));
    detailsPanel.createEl("summary", { text: "Details" });
    const detailsContent = detailsPanel.createDiv({ cls: "chemhover-collapsible-content" });
    detailsContent.createEl("div", { cls: "chemhover-title", text: record.name });
    const details = detailsContent.createDiv({ cls: "chemhover-details" });
    this.addDetail(details, "Formula", record.formula || "Not available");
    this.addDetail(
      details,
      "Molecular weight",
      record.molecularWeight ? `${record.molecularWeight.toFixed(2)} g/mol` : "Not available",
    );
    if (record.synonyms.length) {
      this.addDetail(details, "Synonyms", record.synonyms.slice(0, 5).join(", "));
    }
    this.addDetail(details, "PubChem CID", String(record.cid));

    if (artwork.source === "wikipedia") {
      this.addWikipediaControls(detailsContent, tooltip, record, artwork);
    } else if (artwork.images?.length) {
      this.addWikipediaRestoreControl(detailsContent, tooltip, record, artwork.images);
    }
    this.reposition(tooltip);
  }

  private addWikipediaControls(
    container: HTMLElement,
    tooltip: HTMLElement,
    record: ChemicalRecord,
    artwork: Extract<ChemicalArtwork, { source: "wikipedia" }>,
  ): void {
    const currentImage = artwork.images[artwork.index];
    const controls = container.createDiv({ cls: "chemhover-image-controls" });
    const source = controls.createEl("a", {
      cls: "chemhover-image-source",
      text: currentImage.license
        ? `Image source · ${currentImage.license}`
        : "Image source & license",
      attr: {
        href: currentImage.pageUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        title: currentImage.fileTitle,
      },
    });
    source.setAttribute("aria-label", `Image source and license for ${currentImage.fileTitle}`);

    const navigation = controls.createDiv({ cls: "chemhover-image-navigation" });
    const previous = navigation.createEl("button", {
      text: "‹",
      attr: { type: "button", "aria-label": "Previous structure image" },
    });
    previous.disabled = artwork.images.length < 2;
    previous.addEventListener("click", () => {
      const index = (artwork.index - 1 + artwork.images.length) % artwork.images.length;
      void this.selectWikipediaImage(
        tooltip,
        record,
        artwork.images,
        index,
        this.areDetailsExpanded(tooltip),
      );
    });

    navigation.createSpan({
      cls: "chemhover-image-count",
      text: `${artwork.index + 1} / ${artwork.images.length}`,
    });

    const next = navigation.createEl("button", {
      text: "›",
      attr: { type: "button", "aria-label": "Next structure image" },
    });
    next.disabled = artwork.images.length < 2;
    next.addEventListener("click", () => {
      const index = (artwork.index + 1) % artwork.images.length;
      void this.selectWikipediaImage(
        tooltip,
        record,
        artwork.images,
        index,
        this.areDetailsExpanded(tooltip),
      );
    });

    const fallback = navigation.createEl("button", {
      cls: "chemhover-use-rdkit",
      text: "Use RDKit",
      attr: { type: "button", "aria-label": "Use the RDKit structure instead" },
    });
    fallback.addEventListener("click", () => {
      void this.showRdkitFallback(tooltip, record, artwork.images, {
        source: "rdkit",
        fileTitle: currentImage.fileTitle,
      });
    });
  }

  private addWikipediaRestoreControl(
    container: HTMLElement,
    tooltip: HTMLElement,
    record: ChemicalRecord,
    images: WikipediaStructureImage[],
  ): void {
    const controls = container.createDiv({ cls: "chemhover-image-controls" });
    const restore = controls.createEl("button", {
      cls: "chemhover-use-wikipedia",
      text: "Use Wikipedia",
      attr: { type: "button" },
    });
    restore.addEventListener("click", () => {
      const selectedTitle = record.artworkPreference?.fileTitle;
      const selectedIndex = selectedTitle
        ? images.findIndex((image) => image.fileTitle === selectedTitle)
        : -1;
      void this.selectWikipediaImage(
        tooltip,
        record,
        images,
        selectedIndex >= 0 ? selectedIndex : 0,
        this.areDetailsExpanded(tooltip),
      );
    });
  }

  private async selectWikipediaImage(
    tooltip: HTMLElement,
    record: ChemicalRecord,
    images: WikipediaStructureImage[],
    index: number,
    detailsOpen: boolean,
  ): Promise<void> {
    const selected = images[index];
    if (!selected) return;
    const preference: ChemicalArtworkPreference = {
      source: "wikipedia",
      fileTitle: selected.fileTitle,
    };
    if (!(await this.persistArtworkPreference(record, preference)) || !tooltip.isConnected) return;
    this.showRecord(tooltip, record, { source: "wikipedia", images, index }, detailsOpen);
  }

  private navigateImage(direction: -1 | 1): void {
    const navigation = this.imageNavigation;
    if (!navigation) return;
    const index =
      (navigation.index + direction + navigation.images.length) % navigation.images.length;
    void this.selectWikipediaImage(
      navigation.tooltip,
      navigation.record,
      navigation.images,
      index,
      this.areDetailsExpanded(navigation.tooltip),
    );
  }

  private areDetailsExpanded(tooltip: HTMLElement): boolean {
    return tooltip.querySelector<HTMLDetailsElement>(".chemhover-collapsible")?.open ?? false;
  }

  private async showRdkitFallback(
    tooltip: HTMLElement,
    record: ChemicalRecord,
    images: WikipediaStructureImage[] = [],
    preference?: ChemicalArtworkPreference,
  ): Promise<void> {
    const detailsOpen = this.areDetailsExpanded(tooltip);
    try {
      const svg = await this.renderer.render(record.smiles);
      if (tooltip.isConnected) {
        if (preference && !(await this.persistArtworkPreference(record, preference))) return;
        this.showRecord(tooltip, record, { source: "rdkit", svg, images }, detailsOpen);
      }
    } catch (error) {
      console.error("ChemHover could not render the RDKit fallback.", error);
      this.showMessage(
        tooltip,
        error instanceof Error
          ? error.message
          : "The chemical structure image and RDKit fallback could not be loaded.",
      );
    }
  }

  private async persistArtworkPreference(
    record: ChemicalRecord,
    preference: ChemicalArtworkPreference,
  ): Promise<boolean> {
    try {
      await this.resolver.setArtworkPreference(record.cid, preference);
      record.artworkPreference = preference;
      return true;
    } catch (error) {
      console.error("ChemHover could not save the selected structure artwork.", error);
      new Notice("ChemHover could not save the selected structure artwork. See the developer console.");
      return false;
    }
  }

  private addDetail(container: HTMLElement, label: string, value: string): void {
    const row = container.createDiv({ cls: "chemhover-detail" });
    row.createEl("strong", { text: `${label}: ` });
    row.createSpan({ text: value });
  }

  private showMessage(tooltip: HTMLElement, message: string): void {
    if (tooltip.isConnected) {
      tooltip.replaceChildren();
      this.addDragHandle(tooltip, this.launcherName ?? "Chemical preview");
      tooltip.createDiv({ text: message });
      this.reposition(tooltip);
    }
  }

  private addDragHandle(tooltip: HTMLElement, title: string): void {
    if (!this.launcherPreview) return;
    const handle = tooltip.createDiv({
      cls: "chemhover-drag-handle",
      attr: { "aria-label": "Drag to move chemical preview", tabindex: "0" },
    });
    handle.createSpan({ text: title });
    handle.createSpan({ cls: "chemhover-drag-hint", text: "Drag or use arrow keys" });

    let activePointer: number | undefined;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    handle.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const bounds = tooltip.getBoundingClientRect();
      activePointer = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      startLeft = bounds.left;
      startTop = bounds.top;
      handle.setPointerCapture(event.pointerId);
      handle.addClass("is-dragging");
      event.preventDefault();
    });
    handle.addEventListener("pointermove", (event: PointerEvent) => {
      if (event.pointerId !== activePointer) return;
      this.launcherMoved = true;
      this.placeWithinViewport(
        tooltip,
        startLeft + event.clientX - startX,
        startTop + event.clientY - startY,
      );
    });
    const stopDragging = (event: PointerEvent): void => {
      if (event.pointerId !== activePointer) return;
      activePointer = undefined;
      handle.removeClass("is-dragging");
      if (handle.hasPointerCapture(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }
    };
    handle.addEventListener("pointerup", stopDragging);
    handle.addEventListener("pointercancel", stopDragging);
    handle.addEventListener("lostpointercapture", stopDragging);
  }

  private reposition(tooltip: HTMLElement): void {
    if (this.tooltip !== tooltip) return;
    if (this.launcherPreview) {
      if (this.launcherMoved) {
        const bounds = tooltip.getBoundingClientRect();
        this.placeWithinViewport(tooltip, bounds.left, bounds.top);
      } else {
        this.positionCentered(tooltip);
      }
    } else if (this.hoverTarget) {
      this.position(tooltip, this.hoverTarget);
    }
  }

  private positionCentered(tooltip: HTMLElement): void {
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    this.placeWithinViewport(
      tooltip,
      (viewportWidth - tooltip.offsetWidth) / 2,
      (viewportHeight - tooltip.offsetHeight) / 2,
    );
  }

  private placeWithinViewport(tooltip: HTMLElement, left: number, top: number): void {
    const margin = 12;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const maxLeft = Math.max(margin, viewportWidth - tooltip.offsetWidth - margin);
    const maxTop = Math.max(margin, viewportHeight - tooltip.offsetHeight - margin);
    tooltip.style.left = `${Math.min(Math.max(margin, left), maxLeft)}px`;
    tooltip.style.top = `${Math.min(Math.max(margin, top), maxTop)}px`;
  }

  private position(tooltip: HTMLElement, target: HTMLElement): void {
    const margin = 12;
    const gap = 8;
    const bounds = target.getBoundingClientRect();
    const viewportHeight = document.documentElement.clientHeight;
    const maxLeft = Math.max(margin, window.innerWidth - tooltip.offsetWidth - margin);
    const left = Math.min(Math.max(margin, bounds.left), maxLeft);
    const below = bounds.bottom + gap;
    const above = bounds.top - tooltip.offsetHeight - gap;
    const maxTop = Math.max(margin, viewportHeight - tooltip.offsetHeight - margin);
    const top =
      below + tooltip.offsetHeight <= viewportHeight - margin
        ? below
        : above >= margin
          ? above
          : Math.min(Math.max(margin, below), maxTop);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;

    const renderedBounds = tooltip.getBoundingClientRect();
    if (renderedBounds.bottom > viewportHeight - margin) {
      const correctedTop = Math.max(
        margin,
        top - (renderedBounds.bottom - viewportHeight + margin),
      );
      tooltip.style.top = `${correctedTop}px`;
    }
  }

  private removeTooltip(): void {
    window.clearTimeout(this.hideTimer);
    this.tooltipResizeObserver?.disconnect();
    this.tooltipResizeObserver = undefined;
    this.tooltip?.remove();
    this.tooltip = undefined;
    this.hoverTarget = undefined;
    this.pinned = false;
    this.launcherPreview = false;
    this.launcherMoved = false;
    this.launcherName = undefined;
    this.imageNavigation = undefined;
    document.removeEventListener("keydown", this.handleKeydown, true);
    document.removeEventListener("click", this.handleDocumentClick, true);
    window.removeEventListener("resize", this.handleResize);
  }
}
