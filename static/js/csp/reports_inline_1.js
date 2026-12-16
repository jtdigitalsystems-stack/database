// Extracted from templates/reports.html; execution order preserved.

(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  let allRecords = [];
  let facilityName = "";
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  };
  $("asOf").value = todayISO();
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const text = (obj, keys, fallback="") => {
    for (const k of keys) {
      const v = obj && obj[k];
      if (v !== undefined && v !== null && String(v).trim() !== "" && String(v).trim() !== "---") return String(v).trim();
    }
    return fallback;
  };
  const parseDate = value => {
    if (!value) return null;
    const s = String(value).trim().slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const d = new Date(s+"T00:00:00");
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const iso = d => d ? `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}` : "";
  const dayDiff = (a,b) => Math.round((a.getTime()-b.getTime())/86400000);
  const plusDays = (d,n) => { const x = new Date(d); x.setDate(x.getDate()+n); return x; };
  const weekBounds = date => {
    const monday = new Date(date); monday.setHours(0,0,0,0);
    const dow = (monday.getDay()+6)%7; monday.setDate(monday.getDate()-dow);
    return {start:monday,end:plusDays(monday,6)};
  };
  const norm = s => String(s || "").trim().toLowerCase().replace(/[_-]+/g," ").replace(/\s+/g," ");
  function outcomeOf(d,r) {
    const raw = norm(text(r,["retentionStatus"],text(d,["outcome","retentionStatus","artStatus"],"Unknown")));
    if (/(stop|discontinu|ceased treatment)/.test(raw)) return "Stopped treatment";
    if (/(deceased|died|death)/.test(raw)) return "Deceased / Died";
    if (/(transferred out|transfer out|trans out|trans-out|transout)/.test(raw)) return "Transferred out";
    if (/(ltfu|lost to follow|lost-to-follow)/.test(raw)) return "LTFU";
    if (/(alive on art|active|alive|on art)/.test(raw)) return "Alive on ART / Active";
    if (/(transfer in|transferred in|trans-in)/.test(raw)) return "Transferred in";
    return raw && raw !== "unknown" ? text(r,["retentionStatus"],text(d,["outcome","retentionStatus","artStatus"],"Other / unknown")) : "Other / unknown";
  }
  function recordOf(item) {
    const d = item.demographics && typeof item.demographics==="object" ? item.demographics : {};
    const r = item.registry && typeof item.registry==="object" ? item.registry : {};
    const uic = text(item,["id","uic"],"");
    const name = [text(d,["lastName"]),text(d,["firstName"]),text(d,["middleName"]),text(d,["suffix"])].filter(Boolean).join(", ").replace(/, ([^,]+)$/," $1").trim() || "Name not recorded";
    const outcome = outcomeOf(d,r);
    const nextRefill = parseDate(text(r,["nextRefillDate","runOutDate"],text(d,["nextRefillDate","runOutDate"])));
    const dispenseDate = parseDate(text(d,["dispenseDate"],text(r,["dispenseDate"])));
    const clientCode = text(d,["generated_serial_code"],text(r,["generated_serial_code"],"—"));
    return {
      raw:item, d,r,uic,name,clientCode,outcome,
      enrollment:text(r,["artEnrollmentDate"],text(d,["artDate","incDate"],"")),
      retention:text(r,["retentionStatus"],text(d,["outcome"],"Unknown")),
      // VL status is derived from the numeric/text VL Result, never trusted from a saved status label.
      vlValue:text(r,["vlValue","vlResult","viralLoadResult","VL Result","Laboratory test: Viral Load result (copies/mL)"],text(d,["vlValue","vlResult","viralLoadResult","VL Result","Laboratory test: Viral Load result (copies/mL)"],"—")),
      cd4:text(r,["latestCd4Count"],"—"), nextRefill, dispenseDate
    };
  }
  function allVlRecords(rec) {
    const candidates = [];
    const addLogs = (value, source) => {
      if (Array.isArray(value)) value.forEach(v => {
        if (v && typeof v === "object") candidates.push({...v, __source:source});
      });
      else if (value && typeof value === "object") {
        Object.values(value).forEach(v => {
          if (v && typeof v === "object") candidates.push({...v, __source:source});
        });
      }
    };
    addLogs(rec.d?.vlLogs, "demographics");
    addLogs(rec.r?.vlLogs, "registry");
    // Some saved records keep the most recent VL directly on the registry.
    const directDate = text(rec.r,["vlDate","latestVlDate","viralLoadDate"],text(rec.d,["vlDate","latestVlDate","viralLoadDate"],""));
    const directResult = text(rec.r,["vlValue","vlResult","latestVlResult","viralLoadResult"],text(rec.d,["vlValue","vlResult","latestVlResult","viralLoadResult"],""));
    if (directDate || directResult) candidates.push({date:directDate, result:directResult, __source:"direct"});
    return candidates.map(v => {
      const keys = Object.keys(v || {});
      const dateKey = keys.find(k => /(^date$|vl.*date|date.*vl|testdate|dateperformed|resultdate|date.*viral.*load|viral.*load.*date)/i.test(k));
      const resultKey = keys.find(k => /^(count|result|value|resultvalue|vlvalue|vlresult|viralloadresult|copies|copiesml)$/i.test(k.replace(/[_ -]/g,'')) || /vl.*result|result.*vl|viral.*load.*result|copies.*ml/i.test(k));
      const dateValue = text(v,["date","vlDate","testDate","dateTested","laboratoryTestDate","viralLoadDate","datePerformed","resultDate","vl date","laboratory test: viral load date"], dateKey ? v[dateKey] : "");
      const resultValue = text(v,["count","result","vlValue","vlResult","viralLoadResult","copies","copiesMl","value","resultValue","vl result","laboratory test: viral load result (copies/ml)"], resultKey ? v[resultKey] : "");
      return {date:parseDate(dateValue), rawDate:dateValue, result:resultValue};
    }).filter(v => v.date || v.result);
  }
  function vlOutcome(result) {
    const raw=String(result??"").trim().toUpperCase();
    if (!raw) return "Unknown";
    if (/UNDETECTABLE|UNDETECTED|\bUD\b|\bTND\b|NOT DETECTED|NONE DETECTED|BELOW DETECTION/.test(raw)) return "Undetectable";
    const cleaned=raw.replace(/,/g,"").replace(/COPIES?\s*\/\s*ML|COPIES|CP\/ML|CPM|\s/g,"").replace(/[<>]=?/g,"");
    const n=Number(cleaned);
    if (Number.isFinite(n) && cleaned!=="") return n <= 50 ? "Undetectable" : n < 1000 ? "Suppressed" : "Not Suppressed";
    if (/NOT SUPPRESSED|DETECTED/.test(raw)) return "Not Suppressed";
    if (/SUPPRESSED|DETECTABLE/.test(raw)) return "Suppressed";
    return "Unknown";
  }
  function savedVlStatus(rec) {
    // Use the saved VL STATUS field displayed in dbv3 as the source of truth.
    const raw = text(rec.r, [
      "vlStatus", "VL Status", "vl_status", "viralLoadStatus",
      "latestVlStatus", "latestVLStatus", "viral_load_status"
    ], text(rec.d, [
      "vlStatus", "VL Status", "vl_status", "viralLoadStatus",
      "latestVlStatus", "latestVLStatus", "viral_load_status"
    ], ""));
    const value = norm(raw);
    if (!value || value === "unknown") return "Unknown";
    if (/undetectable|undetected/.test(value)) return "Undetectable";
    if (/not suppressed|unsuppressed/.test(value)) return "Not Suppressed";
    if (/suppressed/.test(value)) return "Suppressed";
    return "Unknown";
  }

  function vlSummary(rec, asOf) {
    // Date-based cascade metrics remain date-based; saved VL STATUS is the
    // source of truth for status counts, matching the VL STATUS shown in dbv3.
    const history=allVlRecords(rec)
      .filter(v=>v.date && v.date<=asOf && String(v.result ?? "").trim() !== "" && String(v.result ?? "").trim() !== "—")
      .sort((a,b)=>b.date-a.date);
    const latest=history[0]||null;
    const windowStart=new Date(asOf);
    windowStart.setFullYear(windowStart.getFullYear()-1);
    windowStart.setDate(windowStart.getDate()+1);
    const recent=history.find(v=>v.date>=windowStart)||null;
    const currentMonth=history.some(v=>v.date.getFullYear()===asOf.getFullYear() && v.date.getMonth()===asOf.getMonth());
    const alive=/alive on art|active/.test(norm(rec.outcome));
    const continuing=/continuing/.test(norm(text(rec.d,["artStatus"],text(rec.r,["artStatus"],""))));
    const naive=history.length===0;
    const eligible=alive && (naive || (continuing && latest && latest.date<windowStart) || currentMonth);
    const tested=alive && !!recent;

    const status = savedVlStatus(rec);
    const statusCountable = alive && status !== "Unknown";
    return {
      eligible,
      tested,
      status,
      undetectable:statusCountable && status==="Undetectable",
      suppressed:statusCountable && (status==="Suppressed"||status==="Undetectable"),
      notSuppressed:statusCountable && status==="Not Suppressed",
      latest,
      resultValue: recent?.result || latest?.result || rec.vlValue
    };
  }
  function refillCategory(rec, asOf) {
    if (!rec.nextRefill) return "No refill date";
    const diff = dayDiff(rec.nextRefill, asOf);
    if (diff < 0) return "Past due";
    const thisWeek = weekBounds(asOf), nextWeek = {start:plusDays(thisWeek.end,1),end:plusDays(thisWeek.end,7)};
    if (rec.nextRefill >= thisWeek.start && rec.nextRefill <= thisWeek.end) return "Due this week";
    if (rec.nextRefill >= nextWeek.start && rec.nextRefill <= nextWeek.end) return "Due next week";
    return diff === 0 ? "Due today" : "Scheduled";
  }
  function pill(label) {
    const n=norm(label);
    let c="";
    if (/past due|ltfu|deceased|died|stopped/.test(n)) c="red";
    else if (/due this week|due next week|no refill date/.test(n)) c="amber";
    else if (/alive on art|active|transferred in/.test(n)) c="green";
    else if (/scheduled|due today/.test(n)) c="blue";
    return `<span class="pill ${c}">${esc(label)}</span>`;
  }
  function showStatus(message, type="") {
    $("status").className="status"+(type?" "+type:"");
    $("status").textContent=message;
  }
  async function load() {
    const btn=$("refreshBtn"); btn.disabled=true; btn.textContent="Loading…";
    showStatus("Loading ART registry records from the authenticated facility…");
    try {
      const res=await fetch("/api/art/registry",{method:"GET",credentials:"same-origin",headers:{"Accept":"application/json","Cache-Control":"no-cache"}});
      const data=await res.json().catch(()=>({}));
      if (!res.ok || data.success !== true || !Array.isArray(data.records)) {
        if (res.status===401) throw new Error("Your staff session is not authenticated. Sign in again, then reopen this report.");
        if (res.status===403) throw new Error(data.error || "Access denied. Check your staff clearance and facility authorization.");
        throw new Error(data.error || `Unable to load ART registry (HTTP ${res.status}).`);
      }
      allRecords=data.records.map(recordOf).filter(r=>r.uic);
      facilityName=data.facility_name || data.facility_id || "";
      $("subtitle").textContent=(facilityName?facilityName+" · ":"")+"Facility-level retention, refill monitoring, and treatment outcomes";
      showStatus(`Loaded ${allRecords.length.toLocaleString()} active ART registry record(s). Report calculations use the selected report date.`, "ok");
      render();
    } catch(err) {
      showStatus(err.message || "Unable to load report data.", "error");
      $("refillRows").innerHTML=`<tr><td colspan="8" class="empty">Could not load data. ${esc(err.message || "")}</td></tr>`;
      $("registryRows").innerHTML=`<tr><td colspan="10" class="empty">Could not load data.</td></tr>`;
    } finally {btn.disabled=false;btn.textContent="↻ Refresh data";}
  }
  function filteredRecords() {
    const asOf=parseDate($("asOf").value)||parseDate(todayISO());
    const outFilter=$("outcomeFilter").value, refFilter=$("refillFilter").value, q=norm($("searchInput").value);
    return allRecords.filter(r=>{
      const outcome=norm(r.outcome), category=norm(refillCategory(r,asOf));
      let om=true;
      if(outFilter==="alive") om=/alive on art|active/.test(outcome);
      else if(outFilter==="deceased") om=/deceased|died/.test(outcome);
      else if(outFilter==="ltfu") om=outcome==="ltfu";
      else if(outFilter==="transout") om=/transferred out/.test(outcome);
      else if(outFilter==="stopped") om=/stopped treatment/.test(outcome);
      else if(outFilter==="other") om=/other|unknown|transferred in/.test(outcome);
      let rm=true;
      if(refFilter==="pastdue") rm=category==="past due";
      else if(refFilter==="thisweek") rm=category==="due this week";
      else if(refFilter==="nextweek") rm=category==="due next week";
      else if(refFilter==="nodate") rm=category==="no refill date";
      const searchable=norm([r.uic,r.name,r.clientCode,r.outcome,r.retention].join(" "));
      return om&&rm&&(!q||searchable.includes(q));
    });
  }
  function renderMetrics() {
    const asOf=parseDate($("asOf").value)||parseDate(todayISO());
    const cats=allRecords.map(r=>({r,cat:refillCategory(r,asOf),vl:vlSummary(r,asOf)}));
    const count=pattern=>allRecords.filter(r=>pattern.test(norm(r.outcome))).length;
    const alive=count(/alive on art|active/);
    const due=cats.filter(x=>x.cat==="Due today"||x.cat==="Due this week").length;
    const ltfu=count(/ltfu|lost to follow/), deceased=count(/deceased|died/), transout=count(/transferred out/);
    const eligible=cats.filter(x=>x.vl.eligible).length;
    const tested=cats.filter(x=>x.vl.tested).length;
    const testedEligible=cats.filter(x=>x.vl.eligible && x.vl.tested).length;
    const suppressed=cats.filter(x=>x.vl.suppressed).length;
    const notSuppressed=cats.filter(x=>x.vl.notSuppressed).length;
    const undetectable=cats.filter(x=>x.vl.undetectable).length;
    const set=(id,n)=>$(id).textContent=Number(n||0).toLocaleString();
    set("m-alive",alive); $("m-due-hint").textContent=`Due: ${due.toLocaleString()}`;
    set("m-ltfu",ltfu);set("m-deceased",deceased);set("m-transout",transout);
    set("m-pastdue",cats.filter(x=>x.cat==="Past due").length);
    set("m-thisweek",cats.filter(x=>x.cat==="Due this week").length);
    set("m-nextweek",cats.filter(x=>x.cat==="Due next week").length);
    set("m-vl-eligible",eligible);set("m-vl-tested",tested);set("m-vl-tested-eligible",testedEligible);
    set("m-not-suppressed",notSuppressed);set("m-suppressed",suppressed);set("m-undetectable",undetectable);
    const refillGroups=[["Past due",cats.filter(x=>x.cat==="Past due").length],["Due this week",cats.filter(x=>x.cat==="Due this week").length],["Due next week",cats.filter(x=>x.cat==="Due next week").length],["No refill date",cats.filter(x=>x.cat==="No refill date").length],["Scheduled / other",cats.filter(x=>!["Past due","Due this week","Due next week","No refill date"].includes(x.cat)).length]];
    drawBars("refillChart",refillGroups);
    const outcomes=new Map();
    allRecords.forEach(r=>outcomes.set(r.outcome,(outcomes.get(r.outcome)||0)+1));
    drawBars("outcomeChart",[...outcomes.entries()].sort((a,b)=>b[1]-a[1]));
  }
  function drawBars(target, groups) {
    const max=Math.max(1,...groups.map(g=>g[1]));
    $(target).innerHTML=groups.length?groups.map(([label,value])=>`<div class="bar-row"><div class="bar-label">${esc(label)}</div><div class="bar-track"><div class="bar-fill" data-width="${Math.max(value?2:0,value/max*100)}"></div></div><div class="bar-value">${value.toLocaleString()}</div></div>`).join(""):'<div class="empty">No records available.</div>';
    $(target).querySelectorAll('.bar-fill[data-width]').forEach(el=>{ el.style.width=(Number(el.dataset.width)||0)+'%'; });
  }
  function render() {
    const asOf=parseDate($("asOf").value)||parseDate(todayISO());
    renderMetrics();
    const list=filteredRecords();
    const refillList=list.filter(r=>["Past due","Due this week","Due next week","No refill date"].includes(refillCategory(r,asOf)))
      .sort((a,b)=>(a.nextRefill?.getTime()??Infinity)-(b.nextRefill?.getTime()??Infinity));
    $("refillCount").textContent=`${refillList.length.toLocaleString()} clients`;
    $("registryCount").textContent=`${list.length.toLocaleString()} records`;
    $("refillRows").innerHTML=refillList.length?refillList.map(r=>{
      const cat=refillCategory(r,asOf), diff=r.nextRefill?dayDiff(r.nextRefill,asOf):null;
      const dayLabel=diff===null?"—":diff<0?`${Math.abs(diff)} day(s) overdue`:diff===0?"Today":`In ${diff} day(s)`;
      return `<tr><td><strong>${esc(r.uic)}</strong></td><td>${esc(r.name)}</td><td>${esc(r.clientCode)}</td><td>${pill(r.outcome)}</td><td>${pill(cat)}</td><td>${esc(r.nextRefill?iso(r.nextRefill):"Not recorded")}</td><td>${esc(r.dispenseDate?iso(r.dispenseDate):"—")}</td><td>${esc(dayLabel)}</td></tr>`;
    }).join(""):'<tr><td colspan="8" class="empty">No clients match the current filters and refill categories.</td></tr>';
    $("registryRows").innerHTML=list.length?list.map(r=>{const vl=vlSummary(r,asOf);const result=vl.resultValue??r.vlValue;return `<tr><td><strong>${esc(r.uic)}</strong></td><td>${esc(r.name)}</td><td>${esc(r.clientCode)}</td><td>${esc(r.enrollment||"—")}</td><td>${pill(r.outcome)}</td><td>${pill(r.retention||"Unknown")}</td><td>${pill(vl.status)}</td><td>${esc(result||"—")}</td><td>${esc(r.cd4)}</td><td>${esc(r.nextRefill?iso(r.nextRefill):"—")}</td></tr>`;}).join(""):'<tr><td colspan="10" class="empty">No records match the current filters.</td></tr>';
  }
  function exportCSV() {
    const asOf=parseDate($("asOf").value)||parseDate(todayISO()), rows=filteredRecords();
    const headers=["UIC","Client name","Client code","ART enrollment date","Treatment outcome","Retention status","VL status","VL value","Latest CD4","Next refill date","Dispense date","Refill category"];
    const values=rows.map(r=>{const vl=vlSummary(r,asOf);return [r.uic,r.name,r.clientCode,r.enrollment,r.outcome,r.retention,vl.status,vl.resultValue??r.vlValue,r.cd4,r.nextRefill?iso(r.nextRefill):"",r.dispenseDate?iso(r.dispenseDate):"",refillCategory(r,asOf)];});
    const csv=[headers,...values].map(row=>row.map(v=>{let s=String(v??"");if(/^[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}).join(",")).join("\r\n");
    const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8;"});
    const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="ART_Treatment_Monitoring_Report.csv";document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
  }
  ["asOf","outcomeFilter","refillFilter"].forEach(id=>$(id).addEventListener("change",render));
  $("searchInput").addEventListener("input",render);
  $("refreshBtn").addEventListener("click",load);
  $("printBtn").addEventListener("click",()=>window.print());
  $("csvBtn").addEventListener("click",exportCSV);
  $("resetBtn").addEventListener("click",()=>{$("asOf").value=todayISO();$("outcomeFilter").value="";$("refillFilter").value="";$("searchInput").value="";render();});
  load();
})();
