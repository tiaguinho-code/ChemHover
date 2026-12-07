import { App, Modal } from "obsidian";
import { ChemicalRecord } from "../database/cache";

export class ChemicalLauncherModal extends Modal {
  private input?: HTMLInputElement;
  private results?: HTMLElement;
  private chemicals: ChemicalRecord[] = [];
  private suggestions: ChemicalRecord[] = [];
  private activeIndex = -1;

  constructor(
    app: App,
    private readonly getChemicals: () => ChemicalRecord[],
    private readonly onChoose: (name: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("chemhover-launcher-modal");
    this.setTitle("Chemical launcher");
    this.chemicals = this.getChemicals();

    this.input = this.contentEl.createEl("input", {
      cls: "chemhover-launcher-input",
      attr: {
        type: "search",
        placeholder: "Type a chemical name",
        "aria-label": "Chemical name",
        autocomplete: "off",
        spellcheck: "false",
      },
    });
    this.results = this.contentEl.createDiv({
      cls: "chemhover-launcher-results",
      attr: { role: "listbox" },
    });
    this.input.addEventListener("input", () => {
      this.activeIndex = -1;
      this.renderSuggestions();
    });
    this.input.addEventListener("keydown", (event) => this.handleKeydown(event));
    this.renderSuggestions();
    window.requestAnimationFrame(() => this.input?.focus());
  }

  onClose(): void {
    this.contentEl.empty();
    this.input = undefined;
    this.results = undefined;
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!this.suggestions.length) return;
      const direction = event.key === "ArrowDown" ? 1 : -1;
      this.activeIndex =
        this.activeIndex < 0
          ? direction > 0
            ? 0
            : this.suggestions.length - 1
          : (this.activeIndex + direction + this.suggestions.length) %
            this.suggestions.length;
      this.updateActiveSuggestion();
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (event.key === "Enter") {
      const query = this.input?.value.trim();
      const selected = this.suggestions[this.activeIndex];
      const name = selected?.name ?? query;
      if (!name) return;
      event.preventDefault();
      event.stopPropagation();
      this.choose(name);
    }
  }

  private renderSuggestions(): void {
    const results = this.results;
    if (!results) return;
    results.empty();

    const query = this.input?.value.trim().toLocaleLowerCase() ?? "";
    this.suggestions = this.chemicals
      .filter((record) =>
        [record.name, ...record.synonyms].some((name) =>
          name.toLocaleLowerCase().includes(query),
        ),
      )
      .sort((left, right) => left.name.localeCompare(right.name))
      .slice(0, 8);
    this.activeIndex = -1;

    for (const record of this.suggestions) {
      const option = results.createEl("button", {
        cls: "chemhover-launcher-option",
        attr: { type: "button", role: "option", "aria-selected": "false" },
      });
      option.createSpan({ text: record.name });
      option.createEl("small", {
        text: record.formula ? `${record.formula} · CID ${record.cid}` : `CID ${record.cid}`,
      });
      option.addEventListener("click", () => this.choose(record.name));
    }

    if (!this.suggestions.length) {
      results.createDiv({
        cls: "chemhover-launcher-empty",
        text: query
          ? "No cached match. Press Enter to look up this name."
          : "Type a name and press Enter to look it up.",
      });
    }
  }

  private updateActiveSuggestion(): void {
    const options = this.results?.querySelectorAll<HTMLButtonElement>(
      ".chemhover-launcher-option",
    );
    options?.forEach((option, index) => {
      const isActive = index === this.activeIndex;
      option.setAttribute("aria-selected", String(isActive));
      option.classList.toggle("is-active", isActive);
      if (isActive) option.scrollIntoView({ block: "nearest" });
    });
  }

  private choose(name: string): void {
    this.close();
    window.setTimeout(() => this.onChoose(name), 0);
  }
}
