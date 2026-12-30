# Offline English Dictionary Pack (`ECDICT`)

This directory contains a sharded, compact JSON build of [ECDICT](https://github.com/skywind3000/ECDICT) (`skywind3000/ECDICT`), distributed under the **MIT License** (see [`LICENSE`](./LICENSE)).

- **Pack ID**: `ecdict-v1` (128 FNV-1a balanced shards in `ecdict-v1/00.json` – `ecdict-v1/7f.json`)
- **Fields**: `phonetic`, `translation` (英汉), `definition` (简明英英), `collins`, `oxford`, `tag`, `bnc`, `frq`, `exchange`, optional cased `word`
- **Filtering**: retains entries carrying dictionary metadata (Collins/Oxford/exam tags/BNC/FRQ frequency), morphological lemmas (`0:` exchange), or both phonetic transcription and English definition, keeping individual shards small for on-demand browser & offline IndexedDB caching.
- **Rebuild**:

```bash
python3 web/scripts/build-ecdict.py /path/to/ecdict.csv /path/to/ECDICT/LICENSE web/public/dict
```
