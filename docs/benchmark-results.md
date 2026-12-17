# Benchmark results

Node v24.22.1, 2026-12-16, Havok WASM, 240 Hz physics (adaptive 960 Hz substeps while bars swing).


### Free traps (default: bases recoil, hop and can be pushed)

| Traps | Bodies | Build (ms) | Idle step (ms) | Cascade step (ms, mean) | Sim s / wall s (cascade) | Activated after window |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 11 | 42 | 0.018 | 0.08 | 51.20 | 1 (5 s) |
| 25 | 107 | 15 | 0.015 | 0.45 | 9.34 | 14 (5 s) |
| 100 | 407 | 18 | 0.022 | 1.67 | 2.50 | 86 (5 s) |
| 500 | 2007 | 46 | 0.032 | 9.49 | 0.44 | 472 (5 s) |
| 1000 | 4007 | 101 | 0.055 | 22.08 | 0.19 | 898 (3 s) |
| 2500 | 10007 | 236 | 0.143 | 40.97 | 0.10 | 1529 (3 s) |

### Traps fixed to the table (`trapsAnchored`)

| Traps | Bodies | Build (ms) | Idle step (ms) | Cascade step (ms, mean) | Sim s / wall s (cascade) | Activated after window |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 11 | 36 | 0.008 | 0.03 | 120.95 | 1 (5 s) |
| 25 | 107 | 6 | 0.012 | 0.29 | 14.56 | 22 (5 s) |
| 100 | 407 | 12 | 0.016 | 1.19 | 3.49 | 91 (5 s) |
| 500 | 2007 | 36 | 0.031 | 6.58 | 0.63 | 489 (5 s) |
| 1000 | 4007 | 72 | 0.052 | 10.91 | 0.38 | 692 (3 s) |
| 2500 | 10007 | 255 | 0.156 | 17.29 | 0.24 | 1061 (3 s) |
