import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmptyState } from "./EmptyState";
import { KpiTile, ReportView } from "./Report";
import { ChartCard } from "./ChartCard";
import { Rail } from "./Rail";
import { RecentMenu, RecentSection } from "./RecentUploads";
import { TopBar } from "./TopBar";
import { Assistant } from "./Assistant";
import { ErrorBoundary } from "./ErrorBoundary";
import { chart, profile, report } from "../test/fixtures";
import type { UiMessage } from "../store/reducers";

describe("EmptyState", () => {
  it("starts on file choice and on drop, and offers the sample", async () => {
    const onFile = vi.fn();
    const onSample = vi.fn();
    render(<EmptyState onFile={onFile} onSample={onSample} />);
    const file = new File(["x"], "data.xlsx");

    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), file);
    expect(onFile).toHaveBeenCalledWith(file);

    fireEvent.drop(screen.getByTestId("dropzone"), { dataTransfer: { files: [file] } });
    expect(onFile).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole("button", { name: /open the demo workbook/i }));
    expect(onSample).toHaveBeenCalledWith();
    expect(screen.getByRole("link", { name: /download the sample/i })).toHaveAttribute("href", "/sample-sales-2025-2026.xlsx");
    expect(screen.getByText(/sent to Google Gemini/)).toBeInTheDocument();
  });
});

describe("KpiTile", () => {
  it("shows the formatted value, the change and its source", () => {
    render(<KpiTile kpi={report.kpis[1]} sources={report.sources} />);
    expect(screen.getByText("25.4%")).toBeInTheDocument();
    expect(screen.getByText("▲ 8.6 pts Jan → May")).toBeInTheDocument();
    expect(screen.getByText("from: Net Profit ÷ Revenue by month")).toBeInTheDocument();
  });
});

describe("ReportView", () => {
  it("renders headline, KPIs, charts, insights and recommendations", () => {
    render(<ReportView report={report} period="Jan 2026 – May 2026" />);
    expect(screen.getByRole("heading", { level: 1, name: report.headline })).toBeInTheDocument();
    expect(screen.getByText("Executive summary · Jan 2026 – May 2026")).toBeInTheDocument();
    expect(screen.getByText("1,098,690")).toBeInTheDocument();
    expect(screen.getByText("Which product drives profit?")).toBeInTheDocument();
    expect(screen.getByText("Gamma is the growth engine")).toBeInTheDocument();
    expect(screen.getByText("Review Beta's cost of goods.")).toBeInTheDocument();
  });

  it("leaves out empty sections", () => {
    render(<ReportView report={{ ...report, kpis: [], charts: [], insights: [], recommendations: [] }} />);
    expect(screen.queryByRole("heading", { name: "Insights" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Key figures")).not.toBeInTheDocument();
  });
});

describe("ChartCard", () => {
  it("titles the chart with its question and offers the data as a table", () => {
    render(<ChartCard chart={chart} />);
    const figure = screen.getByRole("figure");
    expect(within(figure).getByText("Which product drives profit?").tagName).toBe("FIGCAPTION");
    expect(within(figure).getByText("from: Net Profit by Product")).toBeInTheDocument();
    const table = within(figure).getByRole("table", { hidden: true });
    expect(within(table).getByText("124,760")).toBeInTheDocument();
  });

  it.each(["line", "stacked-bar", "scatter"] as const)("renders a %s chart", (type) => {
    render(<ChartCard chart={{ ...chart, type, x: type === "scatter" ? "Net Profit" : chart.x }} />);
    expect(screen.getByRole("figure")).toBeInTheDocument();
  });
});

describe("Rail", () => {
  it("lists columns with kinds and formulas, and quality issues", () => {
    render(<Rail profile={profile} />);
    expect(screen.getByText("Data quality · 2")).toBeInTheDocument();
    expect(screen.getByText(/= Net Profit ÷ Revenue/)).toBeInTheDocument();
    expect(screen.getByText("text → number")).toBeInTheDocument();
    expect(screen.getByText("3 values")).toBeInTheDocument();
    expect(screen.getByText("Watch")).toBeInTheDocument();
  });

  it("toggles on small screens", async () => {
    render(<Rail profile={profile} />);
    const toggle = screen.getByRole("button", { name: /data: columns and quality/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });
});

describe("TopBar", () => {
  it("shows sheet tabs for multi-sheet workbooks and disables them while busy", async () => {
    const onSheet = vi.fn();
    const props = {
      fileName: "two.xlsx",
      sheets: [
        { name: "Sales", rows: 10, columns: 3 },
        { name: "Costs", rows: 4, columns: 2 },
        { name: "Notes", rows: 0, columns: 0 },
      ],
      activeSheet: "Sales",
      onSheet,
      onUpload: () => {},
      onClear: () => {},
      onToggleAssistant: () => {},
    };
    const { rerender } = render(<TopBar {...props} busy={false} />);
    expect(screen.getByRole("button", { name: "Sales" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Notes" })).toBeDisabled();
    expect(screen.getByText("10 rows · 3 columns")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Costs" }));
    expect(onSheet).toHaveBeenCalledWith("Costs");
    rerender(<TopBar {...props} busy />);
    expect(screen.getByRole("button", { name: "Costs" })).toBeDisabled();
  });

  it("invites the user to upload their own file, download the sample or clear", async () => {
    const onUpload = vi.fn();
    const onClear = vi.fn();
    const props = { fileName: "sample-sales-2025-2026.xlsx", sheets: [], activeSheet: null, busy: false, onSheet: () => {}, onUpload, onClear, onToggleAssistant: () => {} };
    const { rerender } = render(<TopBar {...props} isDemo />);

    const file = new File(["x"], "mine.xlsx");
    await userEvent.upload(screen.getByLabelText("Upload your Excel"), file);
    expect(onUpload).toHaveBeenCalledWith(file);

    const download = screen.getByRole("link", { name: /sample file/i });
    expect(download).toHaveAttribute("href", "/sample-sales-2025-2026.xlsx");
    expect(download).toHaveAttribute("download", "sample-sales-2025-2026.xlsx");

    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(onClear).toHaveBeenCalled();

    rerender(<TopBar {...props} fileName="mine.xlsx" isDemo={false} />);
    expect(screen.getByLabelText("Upload another file")).toBeInTheDocument();
  });
});

describe("Assistant", () => {
  const reply: UiMessage = {
    id: "m2",
    role: "assistant",
    content: "**Gamma**, at 32.9%.",
    charts: [],
    sources: [{ id: "c1.1", label: "Margin by Product" }],
    steps: [],
    status: "done",
  };
  const base = {
    enabled: true,
    analysisSteps: [],
    messages: [{ ...reply, id: "m1", role: "user" as const, content: "Best margin?", sources: [] }, reply],
    suggestions: ["Why is Beta lower?"],
    busy: false,
    open: false,
    onClose: () => {},
  };

  it("renders markdown answers with sources, and sends typed questions and suggestions", async () => {
    const onAsk = vi.fn();
    render(<Assistant {...base} onAsk={onAsk} />);
    expect(screen.getByText("Gamma").tagName).toBe("STRONG");
    expect(screen.getByText("from: Margin by Product")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Why is Beta lower?" }));
    expect(onAsk).toHaveBeenCalledWith("Why is Beta lower?");

    await userEvent.type(screen.getByLabelText("Ask about your data"), "Show margin by month{Enter}");
    expect(onAsk).toHaveBeenLastCalledWith("Show margin by month");
    expect(screen.getByLabelText("Ask about your data")).toHaveValue("");
  });

  it("disables input until the analysis is ready and while busy", () => {
    const { rerender } = render(<Assistant {...base} enabled={false} onAsk={() => {}} />);
    expect(screen.getByLabelText("Ask about your data")).toBeDisabled();
    rerender(<Assistant {...base} busy onAsk={() => {}} />);
    expect(screen.getByRole("button", { name: "Why is Beta lower?" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("shows live steps and a thinking indicator while streaming", () => {
    const streaming: UiMessage = { ...reply, content: "", status: "streaming", steps: [{ id: "c1.1", tool: "aggregate", label: "Aggregating…", state: "running" }] };
    render(<Assistant {...base} messages={[streaming]} onAsk={() => {}} />);
    expect(screen.getByText("Aggregating…")).toBeInTheDocument();
    expect(screen.getByLabelText("Running")).toBeInTheDocument();
  });
});

describe("ErrorBoundary", () => {
  it("shows a way out instead of a blank page", () => {
    const Boom = () => {
      throw new Error("kaboom");
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toHaveTextContent("kaboom");
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
    quiet.mockRestore();
  });
});

describe("recorded runs (ADR 0007)", () => {
  it("say a report is a replay, and offer a live run", async () => {
    const onRunLive = vi.fn();
    const recorded = { ...report, recorded: { model: "gemini-flash-latest", recordedAt: "2026-12-08T10:00:00.000Z" } };
    const { rerender } = render(<ReportView report={recorded} onRunLive={onRunLive} />);
    expect(screen.getByText(/Replay of a recorded run · Dec 8, 2026 · gemini-flash-latest/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Run it live" }));
    expect(onRunLive).toHaveBeenCalledWith();
    rerender(<ReportView report={report} onRunLive={onRunLive} />);
    expect(screen.queryByText(/recorded run/)).not.toBeInTheDocument();
  });

  it("label recorded answers and starter questions in the assistant", () => {
    const msg: UiMessage = { id: "m1", role: "assistant", content: "Gamma.", charts: [], sources: [], steps: [], status: "done", recorded: true };
    const props = { enabled: true, analysisSteps: [], suggestions: ["Best margin?"], busy: false, open: false, onAsk: () => {}, onClose: () => {} };
    const { rerender } = render(<Assistant {...props} messages={[]} />);
    expect(screen.getByText("Try asking")).toBeInTheDocument();
    rerender(<Assistant {...props} messages={[msg]} />);
    expect(screen.queryByText("Try asking")).not.toBeInTheDocument();
    expect(screen.getByText("Recorded answer")).toBeInTheDocument();
  });
});

describe("Recent uploads", () => {
  const recent = [
    { id: "a", fileName: "q3.xlsx", size: 20480, at: Date.now() - 5 * 60_000, sessionId: null, sheet: "Sales", headline: "Revenue grew 12%" },
    { id: "b", fileName: "old.xlsx", size: 2048, at: Date.now() - 3 * 86_400_000, sessionId: "s-1" },
  ];

  it("lists files with their headline, sheet, size and age, and opens or removes them", async () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    render(<RecentSection recent={recent} current={null} onOpen={onOpen} onRemove={onRemove} />);
    expect(screen.getByText("Revenue grew 12%")).toBeInTheDocument();
    expect(screen.getByText("Sales · 20 KB · 5 min ago")).toBeInTheDocument();
    expect(screen.getByText("2 KB · 3 d ago")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^q3\.xlsx/ }));
    expect(onOpen).toHaveBeenCalledWith("a");
    await userEvent.click(screen.getByRole("button", { name: "Remove old.xlsx from recent files" }));
    expect(onRemove).toHaveBeenCalledWith("b");
  });

  it("shows nothing without recent files", () => {
    const { container } = render(<RecentSection recent={[]} current={null} onOpen={() => {}} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    render(<RecentMenu recent={[]} current={null} onOpen={() => {}} onRemove={() => {}} onClearAll={() => {}} />);
    expect(screen.queryByRole("button", { name: /recent/i })).not.toBeInTheDocument();
  });

  it("opens as a menu in the top bar, closes on Escape, and clears the history", async () => {
    const onOpen = vi.fn();
    const onClearAll = vi.fn();
    render(<RecentMenu recent={recent} current="a" onOpen={onOpen} onRemove={() => {}} onClearAll={onClearAll} />);
    const toggle = screen.getByRole("button", { name: /recent 2/i });
    await userEvent.click(toggle);
    expect(screen.getByRole("button", { name: /^q3\.xlsx/ })).toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Recent files" })).not.toBeInTheDocument();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole("button", { name: /^old\.xlsx/ }));
    expect(onOpen).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("region", { name: "Recent files" })).not.toBeInTheDocument();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole("button", { name: "Clear history" }));
    expect(onClearAll).toHaveBeenCalled();
  });
});
