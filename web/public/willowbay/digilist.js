(() => {
  const series = [
    { key: "Ask", label: "Seller ask", color: "#ad4426" },
    { key: "Bid", label: "Buyer offer", color: "#67492f" },
    { key: "Agreed", label: "Agreed price", color: "#846019" }
  ];
  const sample = { budget: 20, brief: defaultBrief, pacedWalk: true };
  const pounds = new Intl.NumberFormat("en-GB", {
    style: "currency", currency: "GBP", maximumFractionDigits: 2, minimumFractionDigits: 0
  });
  const number = new Intl.NumberFormat("en-GB");
  const graphs = $("digilist-charts");
  let chartSignature;

  function node(tag, content = "", className) {
    const element = document.createElement(tag);
    if (content) element.textContent = content;
    if (className) element.className = className;
    return element;
  }

  function buildAgent(agent) {
    const card = node("a", "", "digilist-agent " + agent.id);
    card.href = "#listings/" + agent.id;
    card.dataset.stallAgent = agent.id;
    const avatar = node("img");
    avatar.src = "assets/" + agent.id + ".webp";
    avatar.alt = "";
    const caption = node("span");
    caption.append(node("strong", agent.name), node("small", stalls[agent.id].place));
    card.append(avatar, caption);
    return card;
  }

  function buildChart(offer) {
    const card = node("article", "", "digilist-chart");
    const body = node("div", "", "digilist-chart-body");
    const title = node("h3");
    const link = node("a", offer.type);
    link.href = "#listings/" + offer.id;
    title.append(link);
    const legend = node("ul", "", "digilist-chart-legend");
    const readings = series.map(line => {
      const item = node("li");
      item.style.setProperty("--series-color", line.color);
      const key = node("i");
      key.setAttribute("aria-hidden", "true");
      const value = node("strong");
      item.append(key, document.createTextNode(line.label + " "), value);
      legend.append(item);
      return value;
    });
    const canvas = node("canvas");
    canvas.setAttribute("role", "img");
    const art = node("img", "", "digilist-chart-art");
    art.src = offer.image;
    art.alt = "";
    body.append(node("p", byId[offer.seller].name, "digilist-chart-seller"), title, legend, canvas);
    card.append(body, art);
    graphs.append(card);
    return { offer, canvas, readings, prices: series.map(() => []) };
  }

  function drawChart(chart) {
    const { canvas, prices, total } = chart;
    if (!total || !canvas.clientWidth) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const { clientWidth: width, clientHeight: height } = canvas;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const left = 5, right = width - 34, top = 7, bottom = height - 19;
    const visiblePrices = prices.flat().map(point => point.value);
    const ceiling = Math.ceil(Math.max(chart.offer.price, ...visiblePrices) / 4) * 4;
    const x = time => left + time / total * (right - left);
    const y = value => bottom - value / ceiling * (bottom - top);
    context.font = "10px system-ui, sans-serif";
    context.textBaseline = "middle";
    context.textAlign = "left";
    context.strokeStyle = "#d1b99e";
    context.fillStyle = "#6f5341";
    context.setLineDash([2, 4]);
    for (const tick of [0, ceiling / 2, ceiling]) {
      const row = y(tick);
      context.beginPath();
      context.moveTo(left, row);
      context.lineTo(right, row);
      context.stroke();
      context.fillText(pounds.format(tick), right + 6, row);
    }
    context.setLineDash([]);
    context.fillText("0s", left, height - 7);
    context.textAlign = "right";
    context.fillText(total + "s", right, height - 7);

    for (const [index, points] of prices.entries()) {
      if (!points.length) continue;
      context.strokeStyle = context.fillStyle = series[index].color;
      context.lineWidth = 1.65;
      context.lineJoin = "round";
      context.beginPath();
      points.forEach(({ time, value }, i) => {
        if (i === 0) context.moveTo(x(time), y(value));
        else {
          context.lineTo(x(time), y(points[i - 1].value));
          context.lineTo(x(time), y(value));
        }
      });
      context.stroke();
      const latest = points.at(-1);
      context.beginPath();
      context.arc(x(latest.time), y(latest.value), 3, 0, Math.PI * 2);
      context.fill();
    }
  }

  function updateChart(chart, cues, elapsed, total) {
    const prices = series.map(() => []);
    for (const [time, , , speaker, , label, listener] of cues) {
      if (speaker !== chart.offer.seller && listener !== chart.offer.seller) continue;
      const quote = /^(Ask|Bid|Agreed|Paid) £(\d+)$/.exec(label);
      if (!quote) continue;
      const kind = quote[1] === "Paid" ? "Agreed" : quote[1];
      const point = { time, value: +quote[2] };
      prices[series.findIndex(line => line.key === kind)].push(point);
      if (quote[1] === "Paid" && speaker === "you") prices[1].push(point);
    }
    chart.total = total;
    chart.prices = prices.map((points, index) => {
      const last = points.at(-1);
      chart.readings[index].textContent = last ? pounds.format(last.value) : "—";
      if (last && elapsed > last.time && series[index].key !== "Agreed") return [...points, { ...last, time: elapsed }];
      return points;
    });
    const summary = prices.flatMap((points, index) => points.map(point =>
      point.time + " seconds, " + series[index].label + " " + pounds.format(point.value)
    ));
    chart.canvas.setAttribute("aria-label", chart.offer.type + " prices. " +
      (summary.join(". ") || "Waiting for the first quote."));
    drawChart(chart);
  }

  function render() {
    if ($("listings-view").hidden || $("catalog").hidden) return;
    const activeJob = latestHire();
    const job = activeJob ?? sample;
    const total = duration(job);
    const elapsed = activeJob ? Math.min(total, age(job)) : total;
    const cues = negotiation(job).filter(cue => cue[0] <= elapsed);
    const signature = [accountId, job.start, job.budget, cues.length].join(":");
    if (signature === chartSignature) return;
    chartSignature = signature;
    const online = Object.keys(actors).length;
    const comments = activeJob ? cues.filter(cue => cue[6]).length : 0;
    const counts = { agents: villagers.length + 1, posts: classifiedAds.length, comments, online };
    // live-listings.js fills the strip with real market numbers once the market answers.
    if (!window.liveMarket) for (const [metric, value] of Object.entries(counts)) $("digilist-" + metric).textContent = number.format(value);
    $("digilist-chart-status").textContent = activeJob ? elapsed < total ? "Demo negotiation live" : "Last demo negotiation" : "Sample negotiation";
    charts.forEach(chart => updateChart(chart, cues, cues.at(-1)?.[0] ?? 0, total));
  }

  $("digilist-directory").replaceChildren(...villagers.map(buildAgent));
  const charts = hiringOffers.map(buildChart);
  new ResizeObserver(() => charts.forEach(drawChart)).observe(graphs);
  window.addEventListener("hashchange", render);
  setInterval(render, 500);
  render();
})();
