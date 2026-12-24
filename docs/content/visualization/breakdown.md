Models are ranked by the **median of their successful runs in the current filters** for the selected metric, lowest first. For models with successful runs, the median readout and vertical tick show that value; failed runs remain visible but do not affect the ranking. Models without a successful run appear last.

Each mark represents a run visually in three ways.

- **Status** (fill)
  - solid carbon = success
  - red = failed
- **Model quant** (shape)
  - Represents the model's quantisation (e.g. Q4_K_M)
  - "None" means no quantisation
- **KV quant** (outline)
  - The outline colour is the KV cache quantisation used for that run (e.g. Q4_0)
  - "None" means KV cache was not quantised for that run
