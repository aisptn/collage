(() => {
    const body = document.body;
    const mainElement = document.querySelector('main');
    const fileInput = document.getElementById('file-input');
    const openBtn = document.getElementById('open');
    const clearBtn = document.getElementById('clear');
    const saveBtn = document.getElementById('save');

    const resWidthInput = document.getElementById('res-width');
    const resHeightInput = document.getElementById('res-height');

    const tileRatioWInput = document.getElementById('tile-ratio-w');
    const tileRatioHInput = document.getElementById('tile-ratio-h');

    const borderSizeInput = document.getElementById('border-size');
    const borderColorInput = document.getElementById('border-color');

    const canvas = document.getElementById('preview');
    const ctx = canvas.getContext('2d');

    /** @type {{ img: HTMLImageElement, thumb: HTMLCanvasElement|HTMLImageElement, panX: number, panY: number, zoom: number, rotation: number }[]} */
    let images = [];
    let customResolution = false;
    /** @type {{ index: number, x: number, y: number, w: number, h: number, hx: number, hy: number, hs: number, rx: number, ry: number }[]} */
    let tileBounds = [];
    let dragMode = null; // 'reorder' | 'pan' | null
    let dragIndex = null;
    let hoverIndex = null;
    let hoveredTileIndex = null;
    let lastPanPt = null;

    const tooltip = document.createElement('tooltip');
    function showTooltipForRect(text, rx, ry, rw) {
        const rect = canvas.getBoundingClientRect();
        const sx = rect.width / canvas.width;
        const sy = rect.height / canvas.height;
        tooltip.textContent = text;
        tooltip.style.left = `${rect.left + (rx + rw / 2) * sx}px`;
        tooltip.style.top = `${rect.top + ry * sy - 6}px`;
        if (tooltip.parentNode !== body) body.appendChild(tooltip);
    }
    function hideTooltip() {
        if (tooltip.parentNode === body) body.removeChild(tooltip);
    }

    function getTileAspect() {
        const checked = document.querySelector('input[name="tile-aspect"]:checked');
        return checked?.value || 'match';
    }

    function getFillMode() {
        const checked = document.querySelector('input[name="fill-mode"]:checked');
        return checked?.value || 'fill';
    }

    function getCustomTileRatio() {
        const w = Math.max(1, parseFloat(tileRatioWInput.value) || 1);
        const h = Math.max(1, parseFloat(tileRatioHInput.value) || 1);
        return w / h;
    }

    function getFormat() {
        const checked = document.querySelector('input[name="format"]:checked');
        return checked?.value || 'image/jpeg';
    }

    function clamp(val, min, max) {
        return Math.max(min, Math.min(max, val));
    }

    function computeCombinedResolution(imgs) {
        if (!imgs.length) return { width: 1024, height: 1024 };
        const totalArea = imgs.length * 1024 * 1024;
        const side = clamp(Math.round(Math.sqrt(totalArea)), 100, 8192);
        return { width: side, height: side };
    }

    function syncAutoResolution() {
        if (customResolution || images.length === 0) return;
        const { width, height } = computeCombinedResolution(images);
        resWidthInput.value = width;
        resHeightInput.value = height;
    }

    function makeThumb(img) {
        const maxSide = 1200;
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (Math.max(w, h) <= maxSide) return img;
        const s = maxSide / Math.max(w, h);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * s));
        c.height = Math.max(1, Math.round(h * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        return c;
    }

    function drawCover(item, x, y, w, h, useThumb = false) {
        const src = useThumb ? item.thumb : item.img;
        const srcW = src.naturalWidth || src.width;
        const srcH = src.naturalHeight || src.height;
        const panX = item.panX ?? 0.5;
        const panY = item.panY ?? 0.5;
        const zoom = clamp(item.zoom ?? 1, 1, 10);
        const rot = ((item.rotation || 0) % 360 + 360) % 360;
        const rotated = rot === 90 || rot === 270;

        const imgRatio = (rotated ? srcH : srcW) / (rotated ? srcW : srcH);
        const boxRatio = w / h;
        let dw = rotated ? h : w;
        let dh = rotated ? w : h;

        if (imgRatio > boxRatio) {
            dw = (rotated ? w : h) * imgRatio;
            if (rotated) {
                dh = w;
                dw = dh * imgRatio;
            }
        } else if (imgRatio < boxRatio) {
            dh = (rotated ? h : w) / imgRatio;
            if (rotated) {
                dw = h;
                dh = dw / imgRatio;
            }
        }

        const cx = x + w / 2;
        const cy = y + h / 2;
        const maxPanX = Math.max(0, (dw * zoom - w) / 2);
        const maxPanY = Math.max(0, (dh * zoom - h) / 2);
        const offX = (0.5 - panX) * 2 * maxPanX;
        const offY = (0.5 - panY) * 2 * maxPanY;

        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        ctx.translate(cx + offX, cy + offY);
        ctx.rotate((rot * Math.PI) / 180);
        ctx.scale(zoom, zoom);
        ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
    }

    function recordTile(index, x, y, w, h) {
        const rect = canvas.getBoundingClientRect();
        const pxScale = rect.width > 0 ? canvas.width / rect.width : 1;
        const hs = Math.min(28 * pxScale, Math.min(w, h) * 0.45);
        const pad = 6 * pxScale;
        tileBounds.push({ index, x, y, w, h, hx: x + pad, hy: y + h - pad - hs, hs, rx: x + w - pad - hs, ry: y + pad });
    }

    function chooseGrid(count, areaW, areaH, targetTileRatio) {
        let bestCols = 1;
        let bestScore = Infinity;

        for (let cols = 1; cols <= count; cols++) {
            const rows = Math.ceil(count / cols);
            const cellW = areaW / cols;
            const cellH = areaH / rows;
            const cellRatio = cellW / cellH;
            const ratioDiff = Math.abs(Math.log(cellRatio / targetTileRatio));
            const emptyCells = cols * rows - count;
            const score = ratioDiff + emptyCells * 0.15;

            if (score < bestScore) {
                bestScore = score;
                bestCols = cols;
            }
        }

        return { cols: bestCols, rows: Math.ceil(count / bestCols) };
    }

    function renderGrid(W, H, border, tileRatio, useThumb) {
        const n = images.length;
        const innerW = Math.max(1, W - border * 2);
        const innerH = Math.max(1, H - border * 2);

        const { cols, rows } = chooseGrid(n, innerW, innerH, tileRatio);
        const totalGapW = border * (cols - 1);
        const totalGapH = border * (rows - 1);

        const maxCellW = Math.max(1, (innerW - totalGapW) / cols);
        const maxCellH = Math.max(1, (innerH - totalGapH) / rows);

        let cellW = maxCellW;
        let cellH = cellW / tileRatio;
        if (cellH > maxCellH) {
            cellH = maxCellH;
            cellW = cellH * tileRatio;
        }

        const gridW = cols * cellW + totalGapW;
        const gridH = rows * cellH + totalGapH;
        const startX = (W - gridW) / 2;
        const startY = (H - gridH) / 2;

        images.forEach((item, i) => {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = startX + col * (cellW + border);
            const y = startY + row * (cellH + border);
            recordTile(i, x, y, cellW, cellH);
            drawCover(item, x, y, cellW, cellH, useThumb);
        });
    }

    function layoutMasonry(cols, innerW, border) {
        const colW = Math.max(1, (innerW - border * (cols - 1)) / cols);
        const colHeights = new Array(cols).fill(0);
        const placements = [];

        for (let i = 0; i < images.length; i++) {
            const item = images[i];
            let minCol = 0;
            for (let c = 1; c < cols; c++) {
                if (colHeights[c] < colHeights[minCol]) minCol = c;
            }
            const h = colW * (item.img.naturalHeight / item.img.naturalWidth);
            const x = minCol * (colW + border);
            const y = colHeights[minCol];
            placements.push({ item, index: i, x, y, w: colW, h });
            colHeights[minCol] += h + border;
        }

        const totalH = Math.max(1, Math.max(...colHeights) - border);
        return { placements, totalW: innerW, totalH };
    }

    function renderMasonry(W, H, border, fill = false, useThumb = false) {
        const innerW = Math.max(1, W - border * 2);
        const innerH = Math.max(1, H - border * 2);

        let bestCols = 1;
        let bestDiff = Infinity;
        const maxCols = Math.min(images.length, 8);

        for (let cols = 1; cols <= maxCols; cols++) {
            const probe = layoutMasonry(cols, W, 0);
            const diff = Math.abs(probe.totalH - H);
            if (diff < bestDiff) {
                bestDiff = diff;
                bestCols = cols;
            }
        }

        const best = layoutMasonry(bestCols, innerW, border);

        if (fill) {
            const cols = new Map();
            for (const p of best.placements) {
                if (!cols.has(p.x)) cols.set(p.x, []);
                cols.get(p.x).push(p);
            }

            ctx.save();
            ctx.beginPath();
            ctx.rect(border, border, innerW, innerH);
            ctx.clip();

            for (const items of cols.values()) {
                const gapTotal = border * (items.length - 1);
                const availH = Math.max(1, innerH - gapTotal);
                const rawH = items.reduce((sum, item) => sum + item.h, 0);
                const scaleY = availH / rawH;

                let y = border;
                for (const p of items) {
                    const h = p.h * scaleY;
                    const x = border + p.x;
                    recordTile(p.index, x, y, p.w, h);
                    drawCover(p.item, x, y, p.w, h, useThumb);
                    y += h + border;
                }
            }
            ctx.restore();
            return;
        }

        const scale = best.totalH > innerH ? innerH / best.totalH : 1;
        const scaledW = best.totalW * scale;
        const scaledH = best.totalH * scale;
        const offsetX = (W - scaledW) / 2;
        const offsetY = (H - scaledH) / 2;

        for (const p of best.placements) {
            const x = offsetX + p.x * scale;
            const y = offsetY + p.y * scale;
            const w = p.w * scale;
            const h = p.h * scale;
            recordTile(p.index, x, y, w, h);
            ctx.drawImage(p.item.img, x, y, w, h);
        }
    }

    let renderRaf = null;
    function scheduleRender() {
        if (renderRaf !== null) return;
        renderRaf = requestAnimationFrame(() => {
            renderRaf = null;
            render(false);
        });
    }

    function render(isExport = false) {
        if (images.length === 0) return;

        const targetW = clamp(parseInt(resWidthInput.value, 10) || 1080, 100, 8192);
        const targetH = clamp(parseInt(resHeightInput.value, 10) || 1080, 100, 8192);
        const maxBorder = Math.floor(Math.min(targetW, targetH) * 0.1);
        borderSizeInput.max = maxBorder;
        const rawBorder = clamp(parseInt(borderSizeInput.value, 10) || 0, 0, maxBorder);
        borderSizeInput.value = rawBorder;
        const borderColor = borderColorInput.value || '#ffffff';

        const maxPreview = 1600;
        const scale = !isExport && Math.max(targetW, targetH) > maxPreview
            ? maxPreview / Math.max(targetW, targetH)
            : 1;
        const W = Math.max(1, Math.round(targetW * scale));
        const H = Math.max(1, Math.round(targetH * scale));
        const border = Math.round(rawBorder * scale);

        if (canvas.width !== W) canvas.width = W;
        if (canvas.height !== H) canvas.height = H;
        tileBounds = [];

        ctx.fillStyle = borderColor;
        ctx.fillRect(0, 0, W, H);

        const tileAspect = getTileAspect();
        const fillMode = getFillMode();
        const isFill = fillMode === 'fill';

        tileRatioWInput.disabled = tileAspect !== 'custom';
        tileRatioHInput.disabled = tileAspect !== 'custom';

        if (tileAspect === 'original') {
            renderMasonry(W, H, border, isFill, !isExport);
        } else {
            const targetRatio = tileAspect === 'match' ? W / H : getCustomTileRatio();
            renderGrid(W, H, border, targetRatio, !isExport);
        }

        if (!isExport && dragMode === 'reorder' && dragIndex !== null) {
            const src = tileBounds.find((b) => b.index === dragIndex);
            if (src) {
                ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
                ctx.fillRect(src.x, src.y, src.w, src.h);
            }
            if (hoverIndex !== null && hoverIndex !== dragIndex) {
                const dst = tileBounds.find((b) => b.index === hoverIndex);
                if (dst) {
                    ctx.strokeStyle = '#ff3b30';
                    ctx.lineWidth = Math.max(4, Math.min(W, H) * 0.008);
                    ctx.strokeRect(dst.x, dst.y, dst.w, dst.h);
                }
            }
        }
    }

    function getCanvasPoint(e) {
        const rect = canvas.getBoundingClientRect();
        return {
            x: (e.clientX - rect.left) * (canvas.width / rect.width),
            y: (e.clientY - rect.top) * (canvas.height / rect.height),
        };
    }

    function hitTestTile(x, y) {
        for (let i = tileBounds.length - 1; i >= 0; i--) {
            const b = tileBounds[i];
            if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
                return b.index;
            }
        }
        return null;
    }

    function removeImageAt(idx) {
        if (idx < 0 || idx >= images.length) return;
        images.splice(idx, 1);
        hoveredTileIndex = null;
        hideTooltip();
        if (images.length === 0) {
            clearBtn.click();
            return;
        }
        syncAutoResolution();
        render();
    }

    canvas.addEventListener('pointerdown', (e) => {
        if (images.length === 0 || e.button !== 0) return;
        const pt = getCanvasPoint(e);
        const tileHit = hitTestTile(pt.x, pt.y);
        if (tileHit !== null) {
            if (e.altKey && images.length > 1) {
                dragMode = 'reorder';
                dragIndex = tileHit;
                hoverIndex = tileHit;
                canvas.setPointerCapture(e.pointerId);
                render();
            } else {
                dragMode = 'pan';
                dragIndex = tileHit;
                lastPanPt = pt;
                canvas.setPointerCapture(e.pointerId);
            }
        }
    });

    canvas.addEventListener('pointermove', (e) => {
        const pt = getCanvasPoint(e);
        if (dragIndex === null) {
            const tileHit = hitTestTile(pt.x, pt.y);
            hoveredTileIndex = tileHit;
            if (tileHit !== null) {
                const b = tileBounds.find((t) => t.index === tileHit);
                canvas.style.cursor = e.altKey && images.length > 1 ? 'move' : 'grab';
                if (b) showTooltipForRect('drag to pan · alt+drag to reorder · scroll to zoom · r to rotate · d to delete · dblclick to reset', b.x, b.y, b.w);
            } else {
                canvas.style.cursor = 'default';
                hideTooltip();
            }
            return;
        }
        hideTooltip();
        if (dragMode === 'reorder') {
            canvas.style.cursor = 'grabbing';
            const hit = hitTestTile(pt.x, pt.y);
            if (hit !== hoverIndex) {
                hoverIndex = hit;
                scheduleRender();
            }
        } else if (dragMode === 'pan' && lastPanPt) {
            canvas.style.cursor = 'grabbing';
            const b = tileBounds.find((t) => t.index === dragIndex);
            const item = images[dragIndex];
            if (b && item) {
                const dx = pt.x - lastPanPt.x;
                const dy = pt.y - lastPanPt.y;
                item.panX = clamp(item.panX - dx / Math.max(1, b.w), 0, 1);
                item.panY = clamp(item.panY - dy / Math.max(1, b.h), 0, 1);
                lastPanPt = pt;
                scheduleRender();
            }
        }
    });

    canvas.addEventListener('pointerleave', () => {
        hoveredTileIndex = null;
        hideTooltip();
    });

    canvas.addEventListener('wheel', (e) => {
        if (images.length === 0) return;
        const pt = getCanvasPoint(e);
        const hit = hitTestTile(pt.x, pt.y);
        if (hit === null) return;
        e.preventDefault();
        const item = images[hit];
        const step = e.shiftKey ? 1.25 : e.ctrlKey ? 1.02 : 1.1;
        const factor = e.deltaY < 0 ? step : 1 / step;
        item.zoom = clamp((item.zoom ?? 1) * factor, 1, 10);
        scheduleRender();
    }, { passive: false });

    canvas.addEventListener('dblclick', (e) => {
        if (images.length === 0) return;
        const pt = getCanvasPoint(e);
        const hit = hitTestTile(pt.x, pt.y);
        if (hit === null) return;
        const item = images[hit];
        item.zoom = 1;
        item.panX = 0.5;
        item.panY = 0.5;
        render();
    });

    window.addEventListener('blur', hideTooltip);

    const HEADER_SHORTCUTS = {
        open: 'ctrl+o',
        clear: 'ctrl+r',
        save: 'ctrl+s',
        jpeg: 'ctrl+j',
        png: 'ctrl+p',
        webp: 'ctrl+w',
    };

    document.querySelector('header')?.addEventListener('pointerover', (e) => {
        const el = e.target.closest('button, label');
        if (!el) return;
        const id = el.id || el.htmlFor;
        const key = HEADER_SHORTCUTS[id];
        if (!key) return;
        const r = el.getBoundingClientRect();
        tooltip.textContent = `shortcut: ${key}`;
        tooltip.style.left = `${r.left + r.width / 2}px`;
        tooltip.style.top = `${r.bottom + 24}px`;
        if (tooltip.parentNode !== body) body.appendChild(tooltip);
    });

    document.querySelector('header')?.addEventListener('pointerout', (e) => {
        if (e.target.closest('button, label')) hideTooltip();
    });

    function endDrag() {
        if (dragIndex === null) return;
        if (dragMode === 'reorder' && hoverIndex !== null && hoverIndex !== dragIndex) {
            const [moved] = images.splice(dragIndex, 1);
            images.splice(hoverIndex, 0, moved);
        }
        dragMode = null;
        dragIndex = null;
        hoverIndex = null;
        lastPanPt = null;
        render();
    }

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    function loadFiles(fileList) {
        const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) return;

        body.dataset.busy = 'true';

        Promise.all(
            files.map(
                (file) =>
                    new Promise((resolve) => {
                        const img = new Image();
                        const url = URL.createObjectURL(file);
                        img.onload = () => {
                            URL.revokeObjectURL(url);
                            resolve(img);
                        };
                        img.onerror = () => {
                            URL.revokeObjectURL(url);
                            resolve(null);
                        };
                        img.src = url;
                    })
            )
        ).then((loaded) => {
            const valid = loaded.filter(Boolean).map((img) => ({
                img,
                thumb: makeThumb(img),
                panX: 0.5,
                panY: 0.5,
                zoom: 1,
                rotation: 0,
            }));
            if (valid.length > 0) {
                images = images.concat(valid);
                body.dataset.state = 'active';
                mainElement.hidden = false;
                openBtn.classList.remove('outline');
                clearBtn.hidden = false;
                saveBtn.hidden = false;
                syncAutoResolution();
                render();
            }
            delete body.dataset.busy;
        });
    }

    openBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
        loadFiles(e.target.files);
        fileInput.value = '';
    });

    clearBtn.addEventListener('click', () => {
        images = [];
        customResolution = false;
        body.dataset.state = 'empty';
        mainElement.hidden = true;
        openBtn.classList.add('outline');
        clearBtn.hidden = true;
        saveBtn.hidden = true;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    });

    saveBtn.addEventListener('click', () => {
        if (images.length === 0) return;
        render(true);
        const mime = getFormat();
        const ext = mime.split('/')[1];
        const w = canvas.width;
        const h = canvas.height;
        canvas.toBlob(
            (blob) => {
                render(false);
                if (!blob) return;
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `collage-${w}x${h}.${ext}`;
                a.click();
                URL.revokeObjectURL(url);
            },
            mime,
            0.95
        );
    });

    document.querySelectorAll('input[name="tile-aspect"]').forEach((el) => {
        el.addEventListener('change', render);
    });

    document.querySelectorAll('input[name="fill-mode"]').forEach((el) => {
        el.addEventListener('change', render);
    });

    tileRatioWInput.addEventListener('input', render);
    tileRatioHInput.addEventListener('input', render);

    resWidthInput.addEventListener('input', () => {
        customResolution = true;
        render();
    });

    resHeightInput.addEventListener('input', () => {
        customResolution = true;
        render();
    });

    borderSizeInput.addEventListener('input', scheduleRender);

    borderColorInput.addEventListener('input', render);

    const overlay = document.createElement('overlay');

    function toggleOverlay(visible) {
        if (body.dataset.busy === 'true') return;
        const isPresent = overlay.parentNode === body;
        if (visible && !isPresent) body.appendChild(overlay);
        else if (!visible && isPresent) body.removeChild(overlay);
    }

    window.addEventListener('dragenter', (e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            toggleOverlay(true);
        }
    });

    window.addEventListener('dragover', (e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            if (body.dataset.busy === 'true') {
                e.dataTransfer.dropEffect = 'none';
            }
        }
    });

    window.addEventListener('dragleave', (e) => {
        e.preventDefault();
        if (!e.relatedTarget) toggleOverlay(false);
    });

    window.addEventListener('drop', (e) => {
        e.preventDefault();
        toggleOverlay(false);
        if (body.dataset.busy !== 'true' && e.dataTransfer?.files?.length) {
            loadFiles(e.dataTransfer.files);
        }
    });

    window.addEventListener('resize', scheduleRender);

    window.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT' && e.target.type === 'number') return;

        if (hoveredTileIndex !== null && images[hoveredTileIndex]) {
            const step = e.shiftKey ? 0.1 : e.ctrlKey ? 0.004 : 0.02;
            const item = images[hoveredTileIndex];
            if (e.key === 'ArrowLeft') { e.preventDefault(); item.panX = clamp(item.panX + step, 0, 1); scheduleRender(); return; }
            if (e.key === 'ArrowRight') { e.preventDefault(); item.panX = clamp(item.panX - step, 0, 1); scheduleRender(); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); item.panY = clamp(item.panY + step, 0, 1); scheduleRender(); return; }
            if (e.key === 'ArrowDown') { e.preventDefault(); item.panY = clamp(item.panY - step, 0, 1); scheduleRender(); return; }
            if (e.key === 'Delete' || e.key === 'Backspace' || e.key.toLowerCase() === 'd') { e.preventDefault(); removeImageAt(hoveredTileIndex); return; }
            if (e.key.toLowerCase() === 'r') {
                e.preventDefault();
                item.rotation = (item.rotation + (e.shiftKey ? -90 : 90) + 360) % 360;
                scheduleRender();
                return;
            }
        }

        if (!(e.ctrlKey || e.metaKey)) return;
        const key = e.key.toLowerCase();
        if (key === 'o') { e.preventDefault(); openBtn.click(); }
        else if (key === 'r' && !clearBtn.hidden) { e.preventDefault(); clearBtn.click(); }
        else if (key === 's' && !saveBtn.hidden) { e.preventDefault(); saveBtn.click(); }
        else if (key === 'j') { e.preventDefault(); document.getElementById('jpeg').click(); }
        else if (key === 'p') { e.preventDefault(); document.getElementById('png').click(); }
        else if (key === 'w') { e.preventDefault(); document.getElementById('webp').click(); }
    });
})();
