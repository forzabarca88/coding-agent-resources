Each point in this scatter plot is one **successful** run, plotted by how it performed.

Each point represents a run visually in three ways.

- **Model identifier** (fill)
- **Model quant** (shape)
  - Represents the model's quantisation (e.g. Q4_K_M)
  - "None" means no quantisation
- **KV quant** (outline)
  - The outline colour is the KV cache quantisation used for that run (e.g. Q4_0)
  - "None" means KV cache was not quantised for that run

The bottom-left shaded region (least context, fewest turns) can be considered the *optimal* result.

**Notes key/value filters:** Open **Models → Notes key/value**, choose a key and value, then select **Add filter**. The available keys and values come from the evaluation notes, so common pairs such as `thinking: low`, `thinking: medium`, `Model quant: Q4_K_XL`, and `KV quant: None` can be selected without typing them. Different keys combine with AND, while multiple values for the same key combine with OR — for example `thinking: max` OR `thinking: xhigh`, then AND with `Model quant: Q4_K_M`. Use the chip beside an active pair to remove it. These filters apply to both charts, including failed runs in **Runs by Model**.

**Wildcard search:** The Models search also matches model names and free-form notes. `*` and `?` can span the model and notes fields. For example:

- `qwen` — every qwen run
- `Q2_K_XL` — only the runs quantised at Q2_K_XL
- `Model quant:*Q4_K_XL` — only the runs whose **Model quant** is Q4_K_XL
- `KV quant:*None` — only the runs whose **KV quant** is None
- `thinking:low` — runs with the structured pair `thinking: low` (the spaced form also works)
- `qwen3.8-27b*Q4_0` — only Qwen 3.8 27B with Q4_0 in its notes

For information on machine specs, refer to [Evaluation results](evaluation-results.html).
