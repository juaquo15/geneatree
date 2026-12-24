<script lang="ts">
  import { supabase } from '../auth/client';
  import type { MediaLink } from '../model/types';
  import { app } from '../store/app.svelte';
  import { fetchPhoto } from '../store/photos';

  interface Props {
    media: MediaLink;
    alt: string;
  }
  let { media, alt }: Props = $props();
  let url = $state('');

  $effect(() => {
    void app.photosVersion;
    let gone = false;
    let mine = '';
    fetchPhoto(supabase, media).then(
      (blob) => {
        if (gone || !blob) return;
        url = mine = URL.createObjectURL(blob);
      },
      () => {},
    );
    return () => {
      gone = true;
      url = '';
      if (mine) URL.revokeObjectURL(mine);
    };
  });
</script>

{#if url}<img src={url} {alt} />{/if}

<style>
  img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; }
</style>
