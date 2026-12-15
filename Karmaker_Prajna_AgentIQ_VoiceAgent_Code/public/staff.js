const recordsList = document.querySelector("#recordsList");
const recordsStatus = document.querySelector("#recordsStatus");
const refreshButton = document.querySelector("#refreshButton");

function makeRecordEntry(entry) {
  const card = document.createElement("article");
  card.className = "record-entry";
  const head = document.createElement("div");
  head.className = "record-entry-head";
  const title = document.createElement("div");
  title.className = "record-entry-title";
  const name = document.createElement("strong");
  name.textContent = entry.record?.record_type === "callback" ? "Callback" : "Booking request";
  const badge = document.createElement("span");
  badge.className = "record-badge";
  badge.textContent = entry.record?.status || "captured";
  title.append(name, badge);
  const time = document.createElement("time");
  time.className = "record-time";
  time.dateTime = entry.saved_at || "";
  time.textContent = entry.saved_at ? new Date(entry.saved_at).toLocaleString() : "Saved time unavailable";
  head.append(title, time);

  const wrap = document.createElement("div");
  wrap.className = "record-json-wrap";
  const json = JSON.stringify(entry.record || {}, null, 2);
  const pre = document.createElement("pre");
  pre.className = "record-json";
  pre.textContent = json;
  const copy = document.createElement("button");
  copy.className = "record-copy";
  copy.type = "button";
  copy.textContent = "Copy JSON";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(json);
      copy.textContent = "Copied";
      window.setTimeout(() => { copy.textContent = "Copy JSON"; }, 1400);
    } catch {
      recordsStatus.textContent = "Clipboard access is unavailable in this browser.";
    }
  });
  wrap.append(pre, copy);
  card.append(head, wrap);
  return card;
}

async function loadRecords() {
  refreshButton.disabled = true;
  recordsStatus.textContent = "Loading records…";
  try {
    const response = await fetch("/api/records", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load records.");
    recordsList.replaceChildren();
    if (!result.records.length) {
      const empty = document.createElement("div");
      empty.className = "empty-records";
      empty.textContent = "No booking requests or callbacks have been captured yet.";
      recordsList.append(empty);
      recordsStatus.textContent = "0 records";
    } else {
      result.records.forEach((entry) => recordsList.append(makeRecordEntry(entry)));
      recordsStatus.textContent = `${result.records.length} record${result.records.length === 1 ? "" : "s"}`;
    }
  } catch (error) {
    recordsStatus.textContent = error.message;
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", loadRecords);
loadRecords();
