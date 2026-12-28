// Star rating input used by the review forms on the product page and account page.

const STAR_PATH = 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z';
const RATING_LABELS = { 5: 'Exceptional', 4: 'Great', 3: 'Good', 2: 'Fair', 1: 'Poor' };

export function starRatingHtml(name, selected = 5) {
  const stars = [5, 4, 3, 2, 1].map((value) => {
    const id = `${name}Star${value}`;
    const word = value === 1 ? 'star' : 'stars';
    return `
      <input type="radio" name="${name}" id="${id}" value="${value}" ${value === selected ? 'checked' : ''} />
      <label for="${id}" title="${value} ${word} — ${RATING_LABELS[value]}">
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="${STAR_PATH}"/></svg>
        <span class="sr-only">${value} ${word} — ${RATING_LABELS[value]}</span>
      </label>`;
  }).join('');

  return `
    <div class="star-rating" data-star-rating>
      <div class="star-rating-stars" role="radiogroup" aria-label="Rating">
        ${stars}
      </div>
      <span class="star-rating-caption" data-star-caption aria-live="polite">${RATING_LABELS[selected] || ''}</span>
    </div>`;
}

export function initStarRating(root) {
  if (!root) return;
  const wrap = root.matches && root.matches('[data-star-rating]') ? root : root.querySelector('[data-star-rating]');
  if (!wrap) return;

  const inputs = Array.from(wrap.querySelectorAll('input[type="radio"]'));
  const caption = wrap.querySelector('[data-star-caption]');
  const checkedValue = () => Number((wrap.querySelector('input:checked') || {}).value || 0);

  const paint = (value) => {
    inputs.forEach((input) => {
      const label = input.nextElementSibling;
      if (label) label.classList.toggle('is-active', Number(input.value) <= value);
    });
    if (caption) caption.textContent = RATING_LABELS[value] || '';
  };

  inputs.forEach((input) => {
    input.addEventListener('change', () => paint(checkedValue()));
    const label = input.nextElementSibling;
    if (!label) return;
    label.addEventListener('mouseenter', () => paint(Number(input.value)));
    label.addEventListener('mouseleave', () => paint(checkedValue()));
  });

  paint(checkedValue());
}
