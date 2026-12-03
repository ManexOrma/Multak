import { Component, computed, input } from '@angular/core';
import { normalizarColores } from '../core/tema/klub';

/**
 * Escudo del equipo: su foto o, si no tiene, las rayas de la camiseta con sus dos
 * colores. Decorativo (el nombre del equipo siempre va al lado).
 */
@Component({
  selector: 'app-escudo',
  host: {
    class: 'escudo',
    'aria-hidden': 'true',
    '[class.con-foto]': '!!foto()',
    '[style.--escudo-1]': 'colores().color',
    '[style.--escudo-2]': 'colores().secundario',
    '[style.width.px]': 'tamano()',
    '[style.height.px]': 'tamano()',
    '[style.border-radius.px]': 'tamano() * 0.34',
  },
  template: `
    @if (foto(); as url) {
      <!-- Sin fundido y sin esperar: la foto tiene que estar desde el primer momento. -->
      <img
        [src]="url"
        alt=""
        [width]="tamano()"
        [height]="tamano()"
        crossorigin="anonymous"
        decoding="sync"
        loading="eager"
      />
    }
  `,
  styles: `
    :host {
      position: relative;
      flex-shrink: 0;
      display: block;
      overflow: hidden;
      background: repeating-linear-gradient(90deg, var(--escudo-1) 0 20%, var(--escudo-2) 20% 40%);
      box-shadow:
        inset 0 0 0 2px var(--escudo-1),
        0 6px 14px color-mix(in srgb, var(--escudo-1) 30%, transparent);
      transition: transform 260ms var(--ease-muelle);
    }

    // Brillo de tela muy suave: los dos colores se tienen que ver tal cual.
    :host::after {
      content: '';
      position: absolute;
      inset: 0;
      border-radius: inherit;
      background: linear-gradient(150deg, rgb(255 255 255 / 0.12), transparent 45%);
      pointer-events: none;
    }

    // Con foto no se pintan las rayas debajo (se verían un instante mientras carga).
    :host(.con-foto) {
      background: var(--relleno);
    }

    img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
  `,
})
export class Escudo {
  readonly color = input<string | null | undefined>();
  readonly secundario = input<string | null | undefined>();
  readonly foto = input<string | null | undefined>();
  readonly tamano = input(40);

  protected readonly colores = computed(() => normalizarColores(this.color(), this.secundario()));
}
