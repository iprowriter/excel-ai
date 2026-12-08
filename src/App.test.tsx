import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { SAMPLE_NAME, useApp } from "./store/useApp";
import { recentStore } from "./lib/recentStore";
import type { StreamEvent } from "./types";
import { initialAnalysis } from "./store/reducers";
import { analysisEvents, jsonResponse, report, snapshot, sse, streamResponse } from "./test/fixtures";

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: Handler) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => handler(String(url), init));
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(async () => {
  await recentStore.clear();
  useApp.setState({ ...initialAnalysis, recent: [], uploadId: null });
  // Most tests start on the upload screen; the demo tests below remove this.
  sessionStorage.setItem("demoCleared", "1");
});

const demoEvents = analysisEvents.map((e) => (e.event === "session" ? { ...e, data: { ...e.data, fileName: SAMPLE_NAME } } : e));
const xlsxResponse = () => new Response(new Blob(["PK fake xlsx"]), { status: 200 });

describe("App demo workbook", () => {
  beforeEach(() => sessionStorage.removeItem("demoCleared"));

  it("opens the demo on first visit, with a download link, and keeps it out of Recent", async () => {
    const fetchMock = mockFetch((url) => {
      if (url.endsWith(`/${SAMPLE_NAME}`)) return xlsxResponse();
      if (url.endsWith("/api/analyses")) return streamResponse(sse(demoEvents));
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);

    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    const posted = (fetchMock.mock.calls.find(([u]) => String(u).endsWith("/api/analyses"))![1]!.body as FormData).get("file") as File;
    expect(posted.name).toBe(SAMPLE_NAME);
    expect(screen.getByText(/fictional sales workbook/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /download the sample/i })).toHaveAttribute("download", SAMPLE_NAME);
    expect(screen.getByLabelText("Upload your Excel")).toBeInTheDocument();
    expect(useApp.getState().recent).toEqual([]);
  });

  it("replays the recorded demo, answers a starter chip from the recording, and runs live on request", async () => {
    const recordedReport = { ...report, recorded: { model: "gemini-flash-latest", recordedAt: "2026-12-08T10:00:00.000Z" } };
    const recordedEvents = demoEvents.map((e) => (e.event === "report" ? { ...e, data: recordedReport } : e));
    recordedEvents.splice(-1, 0, { event: "suggestions", data: ["Which product has the best margin?"] });
    const fetchMock = mockFetch((url) => {
      if (url.endsWith(`/${SAMPLE_NAME}`)) return xlsxResponse();
      if (url.endsWith("/api/analyses")) return streamResponse(sse(recordedEvents));
      if (url.endsWith("/messages"))
        return streamResponse(
          sse([
            { event: "token", data: { text: "**Gamma**, at 32.9%." } },
            { event: "done", data: { ms: 1, toolCalls: 1, recorded: true } },
          ])
        );
      if (url.endsWith("/sheet")) return streamResponse(sse(analysisEvents));
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    expect(await screen.findByText(/Replay of a recorded run/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Which product has the best margin?" }));
    expect(await screen.findByText("Recorded answer")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Run it live" }));
    await waitFor(() => expect(screen.queryByText(/Replay of a recorded run/)).not.toBeInTheDocument());
    const live = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/sheet"))!;
    expect(JSON.parse(String(live[1]!.body))).toEqual({ sheet: "Sheet1", live: true });
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(screen.getByText("Recorded answer")).toBeInTheDocument();
  });

  it("replaces the demo when the user uploads their own file from the top bar", async () => {
    let uploads = 0;
    mockFetch((url) => {
      if (url.endsWith(`/${SAMPLE_NAME}`)) return xlsxResponse();
      if (url.endsWith("/api/analyses")) return streamResponse(sse(uploads++ === 0 ? demoEvents : analysisEvents));
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    await screen.findByText(/fictional sales workbook/);

    await userEvent.upload(screen.getByLabelText("Upload your Excel"), new File(["x"], "financial_analysis_2026.xlsx"));
    expect(await screen.findByLabelText("Upload another file")).toBeInTheDocument();
    expect(screen.queryByText(/fictional sales workbook/)).not.toBeInTheDocument();
    await waitFor(() => expect(useApp.getState().recent[0]).toMatchObject({ fileName: "financial_analysis_2026.xlsx" }));
  });

  it("clears everything and stays cleared after a refresh", async () => {
    mockFetch((url, init) => {
      if (url.endsWith(`/${SAMPLE_NAME}`)) return xlsxResponse();
      if (url.endsWith("/api/analyses")) return streamResponse(sse(demoEvents));
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      throw new Error(`unexpected ${url}`);
    });
    const { unmount } = render(<App />);
    await screen.findByText(/fictional sales workbook/);
    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getByTestId("dropzone")).toBeInTheDocument();

    unmount();
    useApp.setState({ ...initialAnalysis });
    render(<App />);
    expect(screen.getByTestId("dropzone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open the demo workbook/i })).toBeInTheDocument();
  });

  it("opens the demo with a notice when this tab's analysis has expired", async () => {
    sessionStorage.setItem("currentSession", "gone");
    mockFetch((url) => {
      if (url.endsWith("/api/sessions/gone")) return jsonResponse({ error: "Session expired." }, 404);
      if (url.endsWith(`/${SAMPLE_NAME}`)) return xlsxResponse();
      if (url.endsWith("/api/analyses")) return streamResponse(sse(demoEvents));
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("That analysis has expired. Showing the demo workbook instead.");
  });

  it("doesn't retry with the demo when the server is down, and the demo button still works", async () => {
    sessionStorage.setItem("currentSession", "s-1");
    let up = false;
    const fetchMock = mockFetch((url) => {
      if (!up && url.includes("/api/")) return Promise.reject(new TypeError("Failed to fetch"));
      if (url.endsWith(`/${SAMPLE_NAME}`)) return xlsxResponse();
      if (url.endsWith("/api/analyses")) return streamResponse(sse(demoEvents));
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Can't reach the server/);
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith(`/${SAMPLE_NAME}`))).toBe(false);

    // The server is back: clicking the button must start the demo, not render the click event.
    up = true;
    await userEvent.click(screen.getByRole("button", { name: /open the demo workbook/i }));
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("falls back to the upload screen if the demo file can't be fetched", async () => {
    mockFetch(() => new Response("missing", { status: 404 }));
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the demo workbook.");
    expect(screen.getByTestId("dropzone")).toBeInTheDocument();
  });
});

describe("App", () => {
  it("uploads a file and shows the report, then answers a question", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/analyses")) return streamResponse(sse(analysisEvents));
      if (url.endsWith("/messages"))
        return streamResponse(
          sse([
            { event: "step", data: { id: "c1.1", tool: "aggregate", label: "Margin by Product", state: "end", summary: "3 groups" } },
            { event: "token", data: { text: "**Gamma**, " } },
            { event: "token", data: { text: "at 32.9%." } },
            { event: "suggestions", data: ["Why is Beta lower?"] },
            { event: "done", data: { ms: 1, toolCalls: 1 } },
          ])
        );
      throw new Error(`unexpected ${url}`);
    });

    render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "financial_analysis_2026.xlsx"));

    expect(await screen.findByRole("heading", { level: 1, name: "Revenue grew 40.5% from January to May." })).toBeInTheDocument();
    expect(screen.getByText("Executive summary · Jan 2026 – May 2026")).toBeInTheDocument();
    expect(screen.getByText("Data quality · 2")).toBeInTheDocument();
    expect(sessionStorage.getItem("currentSession")).toBe("s-1");
    await waitFor(() => expect(useApp.getState().recent[0]).toMatchObject({ sessionId: "s-1", headline: "Revenue grew 40.5% from January to May." }));

    await userEvent.type(screen.getByLabelText("Ask about your data"), "Which product has the best margin?{Enter}");
    expect(await screen.findByText("Gamma", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByText("from: Margin by Product")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Why is Beta lower?" })).toBeInTheDocument();
  });

  it("shows the server's error for a rejected upload and stays on the upload screen", async () => {
    mockFetch(() => jsonResponse({ error: "Every sheet in this workbook is empty." }, 400));
    render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "empty.xlsx"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Every sheet in this workbook is empty.");
    expect(screen.getByTestId("dropzone")).toBeInTheDocument();
  });

  it("refuses non-xlsx files without calling the server", async () => {
    const fetchMock = mockFetch(() => jsonResponse({}));
    render(<App />);
    const input = screen.getByLabelText(/choose an \.xlsx file/i);
    await userEvent.upload(input, new File(["a,b"], "data.csv"), { applyAccept: false });
    expect(await screen.findByRole("alert")).toHaveTextContent("Only .xlsx files are supported.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("restores the current session after a refresh", async () => {
    sessionStorage.setItem("currentSession", "s-1");
    mockFetch((url) => (url.endsWith("/api/sessions/s-1") ? jsonResponse(snapshot) : jsonResponse({}, 500)));
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: snapshot.report!.headline })).toBeInTheDocument();
  });

  it("re-runs the analysis when a restored session has no report (reloaded mid-analysis)", async () => {
    sessionStorage.setItem("currentSession", "s-1");
    const fetchMock = mockFetch((url, init) => {
      if (url.endsWith("/api/sessions/s-1") && init?.method === "GET")
        return jsonResponse({ ...snapshot, report: null, messages: [{ role: "user", content: "asked meanwhile" }, { role: "assistant", content: "An answer" }] });
      if (url.endsWith("/api/sessions/s-1/sheet")) return streamResponse(sse(analysisEvents));
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    const rerun = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/sheet"))!;
    expect(JSON.parse(String(rerun[1]!.body))).toEqual({ sheet: "Sheet1" });
    expect(screen.getByText("An answer")).toBeInTheDocument();
    expect(screen.queryByText("Planning the analysis…")).not.toBeInTheDocument();
  });

  it("offers to write the report again when an analysis ends without one", async () => {
    let calls = 0;
    mockFetch((url) => {
      if (url.endsWith("/api/analyses")) return streamResponse(sse(analysisEvents.filter((e) => e.event !== "report")));
      if (url.endsWith("/sheet")) {
        calls++;
        return streamResponse(sse(analysisEvents));
      }
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "financial_analysis_2026.xlsx"));
    expect(await screen.findByText("The report didn't finish")).toBeInTheDocument();
    expect(screen.queryByText("Planning the analysis…")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /write the report again/i }));
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(calls).toBe(1);
  });

  it("explains an expired session that isn't in Recent", async () => {
    sessionStorage.setItem("currentSession", "gone");
    mockFetch(() => jsonResponse({ error: "Session expired." }, 404));
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/expired/);
    expect(sessionStorage.getItem("currentSession")).toBeNull();
  });

  it("clears the analysis and deletes its data on the server", async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url.endsWith("/api/analyses")) return streamResponse(sse(analysisEvents));
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      throw new Error(`unexpected ${url}`);
    });
    render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "financial_analysis_2026.xlsx"));
    await screen.findByRole("heading", { level: 1, name: /Revenue grew/ });

    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getByTestId("dropzone")).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true));
    // The file stays in this browser's Recent, without its deleted session.
    await waitFor(() => expect(useApp.getState().recent).toEqual([expect.objectContaining({ fileName: "financial_analysis_2026.xlsx", sessionId: null })]));
    expect(screen.getByRole("heading", { name: "Your recent files" })).toBeInTheDocument();
  });

  it("shows live steps while the analysis runs", async () => {
    let finish!: () => void;
    mockFetch(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode(sse(analysisEvents.slice(0, 3))));
              finish = () => {
                controller.enqueue(enc.encode(sse(analysisEvents.slice(3))));
                controller.close();
              };
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } }
        )
    );
    render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "financial_analysis_2026.xlsx"));
    const main = await screen.findByRole("main");
    expect(await within(main).findByText("Building a time series…")).toBeInTheDocument();
    expect(within(main).getByText("What the assistant is doing")).toBeInTheDocument();
    expect(screen.getByLabelText("Ask about your data")).toBeDisabled();
    finish();
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
  });
});

describe("App recent uploads (ADR 0008)", () => {
  const chatEvents: StreamEvent[] = [
    { event: "token", data: { text: "Gamma." } },
    { event: "suggestions", data: ["Why?"] },
    { event: "done", data: { ms: 1, toolCalls: 0 } },
  ];

  async function uploadAndAsk() {
    render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "financial_analysis_2026.xlsx"));
    await screen.findByRole("heading", { level: 1, name: /Revenue grew/ });
    await userEvent.type(screen.getByLabelText("Ask about your data"), "Best margin?{Enter}");
    await screen.findByText("Gamma.");
    await waitFor(() => expect(useApp.getState().recent[0]?.sessionId).toBe("s-1"));
  }

  it("reopens a recent file's live session from the top bar", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/analyses")) return streamResponse(sse(analysisEvents));
      if (url.endsWith("/messages")) return streamResponse(sse(chatEvents));
      if (url.endsWith("/api/sessions/s-1")) return jsonResponse({ ...snapshot, messages: [{ role: "user", content: "Best margin?" }, { role: "assistant", content: "Gamma." }] });
      throw new Error(`unexpected ${url}`);
    });
    await uploadAndAsk();
    useApp.getState().reset();
    await userEvent.click(await screen.findByRole("button", { name: /^financial_analysis_2026\.xlsx/ }));
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(screen.getByText("Gamma.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /recent 1/i })).toBeInTheDocument();
  });

  it("rebuilds an expired session from the saved file, report and chat, without a new analysis", async () => {
    let restoreField: unknown = null;
    mockFetch((url, init) => {
      if (url.endsWith("/api/analyses")) {
        const form = init?.body as FormData;
        if (!form.get("restore")) return streamResponse(sse(analysisEvents));
        restoreField = JSON.parse(String(form.get("restore")));
        return streamResponse(
          sse([
            { event: "session", data: { ...snapshot, sessionId: "s-2", activeSheet: "Sheet1" } },
            { event: "profile", data: snapshot.profile },
            { event: "report", data: report },
            { event: "suggestions", data: ["Why?"] },
            { event: "done", data: { ms: 0, toolCalls: 0 } },
          ])
        );
      }
      if (url.endsWith("/messages")) return streamResponse(sse(chatEvents));
      if (url.endsWith("/api/sessions/s-1")) return jsonResponse({ error: "Session expired." }, 404);
      throw new Error(`unexpected ${url}`);
    });
    await uploadAndAsk();
    useApp.getState().reset();
    await userEvent.click(await screen.findByRole("button", { name: /^financial_analysis_2026\.xlsx/ }));
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(screen.getByText("Gamma.")).toBeInTheDocument();
    expect(restoreField).toMatchObject({
      sheet: "Sheet1",
      report: { headline: report.headline },
      messages: [{ role: "user", content: "Best margin?" }, { role: "assistant", content: "Gamma." }],
      suggestions: ["Why?"],
    });
    await waitFor(() => expect(useApp.getState().recent[0]?.sessionId).toBe("s-2"));
  });

  it("recovers from an expired session on reload", async () => {
    mockFetch((url, init) => {
      if (url.endsWith("/api/analyses")) {
        const restoring = !!(init?.body as FormData).get("restore");
        return streamResponse(sse(restoring ? analysisEvents.map((e) => (e.event === "session" ? { ...e, data: { ...e.data, sessionId: "s-2" } } : e)) : analysisEvents));
      }
      if (url.endsWith("/api/sessions/s-1")) return jsonResponse({ error: "Session expired." }, 404);
      throw new Error(`unexpected ${url}`);
    });
    const { unmount } = render(<App />);
    await userEvent.upload(screen.getByLabelText(/choose an \.xlsx file/i), new File(["x"], "financial_analysis_2026.xlsx"));
    await screen.findByRole("heading", { level: 1, name: /Revenue grew/ });
    await waitFor(() => expect(useApp.getState().recent[0]?.headline).toBeTruthy());
    unmount();
    useApp.setState({ ...initialAnalysis, recent: [], uploadId: null });
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: /Revenue grew/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(sessionStorage.getItem("currentSession")).toBe("s-2");
  });

  it("removes files from Recent", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/analyses")) return streamResponse(sse(analysisEvents));
      if (url.endsWith("/messages")) return streamResponse(sse(chatEvents));
      throw new Error(`unexpected ${url}`);
    });
    await uploadAndAsk();
    useApp.getState().reset();
    await userEvent.click(await screen.findByRole("button", { name: "Remove financial_analysis_2026.xlsx from recent files" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Your recent files" })).not.toBeInTheDocument());
    expect(await recentStore.list()).toEqual([]);
  });
});
