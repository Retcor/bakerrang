# Story Book asset provenance

- `src/assets/bakerrang-logo.png`: copied byte-for-byte from the canonical `web/brand/bakerrang-logo.png` (SHA-256 `566F541991BAFFFCA487C7D8FC105922BCC03361D175DAC843770C0D0EA84A21`).
- PWA/favicons: rasterized from the approved `web/.impeccable/mocks/storybook-icon.svg`; its BakerRang badge embeds the same canonical logo.
- Literata font files and `src/fonts/OFL.txt`: Google Fonts Literata, licensed under the SIL Open Font License 1.1. Roman variable font is used at weights 400–600; italic variable font is used at weight 400. No synthetic styles are enabled.
- `src/assets/styles/{id}.webp` (640px sample) and `{id}-thumb.webp` (128px): picture-style examples generated with OpenAI `gpt-image-2.6-flare` on 2026-12-22 from the style wording in `server/domain/imageStyles.js`.
