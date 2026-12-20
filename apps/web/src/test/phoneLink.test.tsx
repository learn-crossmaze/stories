import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { internationalDigits, isMobile, PhoneLink, phoneText, telLink, whatsappLink } from '../shared/PhoneLink';
import { t } from '../strings';

describe('phone numbers', () => {
  it('puts a number in international form, India when no country is given', () => {
    expect(internationalDigits('+919876543210')).toBe('919876543210'); // as members are stored
    expect(internationalDigits('98765 43210')).toBe('919876543210');
    expect(internationalDigits('098765-43210')).toBe('919876543210');
    expect(internationalDigits('91 98765 43210')).toBe('919876543210');
    expect(internationalDigits('080 2345 6789')).toBe('918023456789'); // a landline with its STD code
    expect(internationalDigits('+44 20 7946 0958')).toBe('442079460958');
    expect(internationalDigits('0044 20 7946 0958')).toBe('442079460958');
    expect(internationalDigits('1800 123 4567')).toBeNull(); // toll-free: no country to add
    expect(internationalDigits('12345')).toBeNull();
  });

  it('offers WhatsApp for mobiles only', () => {
    expect(isMobile('+919876543210')).toBe(true);
    expect(isMobile('6123456789')).toBe(true);
    expect(isMobile('080 2345 6789')).toBe(false); // a leading 0: a landline with its STD code
    expect(isMobile('+91 22 2345 6789')).toBe(false); // Mumbai landline
    expect(isMobile('+44 7700 900123')).toBe(true); // another country: can't tell, so offered
    expect(isMobile('1800 123 4567')).toBe(false);
    expect(isMobile('')).toBe(false);
    expect(isMobile(null)).toBe(false);
  });

  it('shows Indian mobiles grouped, anything else as typed', () => {
    expect(phoneText('+919876543210')).toBe('98765 43210');
    expect(phoneText(' 080 2345 6789 ')).toBe('080 2345 6789');
    expect(phoneText('1800 123 4567')).toBe('1800 123 4567');
  });

  it('dials in international form, and types the message into WhatsApp', () => {
    expect(telLink('98765 43210')).toBe('tel:+919876543210');
    expect(telLink('1800 123 4567')).toBe('tel:18001234567');
    expect(whatsappLink('+919876543210')).toBe('https://wa.me/919876543210');
    expect(whatsappLink('9876543210', 'Hello Asha & co?')).toBe('https://wa.me/919876543210?text=Hello%20Asha%20%26%20co%3F');
  });
});

describe('PhoneLink', () => {
  it('calls the number and opens WhatsApp beside it, saying whose number it is', () => {
    render(<PhoneLink number="+919876543210" name="Asha Rao" message={t.waHello('Asha')} />);
    const call = screen.getByRole('link', { name: t.phoneCall('98765 43210', 'Asha Rao') });
    expect(call).toHaveAttribute('href', 'tel:+919876543210');
    expect(call).toHaveTextContent('98765 43210');
    const wa = screen.getByRole('link', { name: t.phoneWhatsApp('98765 43210', 'Asha Rao') });
    expect(wa).toHaveAttribute('href', `https://wa.me/919876543210?text=${encodeURIComponent(t.waHello('Asha'))}`);
    expect(wa).toHaveAttribute('target', '_blank');
    expect(wa).toHaveAttribute('rel', 'noopener noreferrer');
    // The icons are decoration: the links' names say it all.
    for (const svg of document.querySelectorAll('svg')) expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('gives a landline the call only', () => {
    render(<PhoneLink number="080 2345 6789" name="Central" />);
    expect(screen.getByRole('link', { name: t.phoneCall('080 2345 6789', 'Central') })).toHaveAttribute('href', 'tel:+918023456789');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('shows what it is given for no number', () => {
    const { container, rerender } = render(<PhoneLink number={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PhoneLink number="  " empty="—" />);
    expect(container).toHaveTextContent('—');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('names the number itself when there is no name', () => {
    render(<PhoneLink number="9876543210" />);
    expect(screen.getByRole('link', { name: t.phoneCall('98765 43210') })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t.phoneWhatsApp('98765 43210') })).toBeInTheDocument();
  });
});
