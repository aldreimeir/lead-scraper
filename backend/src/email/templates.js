// Starter sequences. Plain, short and specific: they read like a person wrote them, which is
// what keeps cold email in Gmail's Primary tab.
export const TEMPLATES = [
  {
    key: 'brands',
    name: 'Luxury & lifestyle brands',
    description: 'Fashion, beauty, fragrance, jewellery, outdoor and consumer tech labels.',
    steps: [
      {
        delay_days: 0,
        subject: 'Quick idea for {{company}}',
        body_text: `Hi {{first_name|there}},

I'm with Human Studios, a creative and brand studio here in Sydney. We make campaign imagery, content and brand work for fashion, beauty and lifestyle labels.

{{personal_line|I've been following what you've been putting out lately and had a couple of ideas for your next campaign.}}

Would you be up for a coffee in the next few weeks? I'd bring a few ideas made for {{company}} rather than a generic deck.

Best,
{{sender_first_name|The Human Studios team}}`,
      },
      {
        delay_days: 3,
        subject: '',
        body_text: `Hi {{first_name|there}},

Just bringing this back to the top of your inbox. If it's easier, I can send two or three recent projects first so you can see if our style fits {{company}}.

{{sender_first_name|The Human Studios team}}`,
      },
      {
        delay_days: 5,
        subject: '',
        body_text: `Hi {{first_name|there}},

Last note from me. If content or campaign imagery is on the cards for {{company}} this season, I'd love to show you what we'd do. If the timing's off, no worries at all.

{{sender_first_name|The Human Studios team}}`,
      },
    ],
  },
  {
    key: 'stockists',
    name: 'Concept stores & stockists',
    description: 'Multi-brand boutiques: in-store content, campaigns and brand partnerships.',
    steps: [
      {
        delay_days: 0,
        subject: '{{company}} content',
        body_text: `Hi {{first_name|there}},

I'm with Human Studios, a Sydney creative studio. We shoot campaign and product content and build brand work for high-end fashion and lifestyle retailers.

{{personal_line|Your edit of labels is one of the best in Sydney, and I think there's a strong story to tell around it.}}

Could I come by the store or buy you a coffee and share a few ideas?

Best,
{{sender_first_name|The Human Studios team}}`,
      },
      {
        delay_days: 4,
        subject: '',
        body_text: `Hi {{first_name|there}},

Following up on this in case it slipped past. Happy to drop in whenever suits.

{{sender_first_name|The Human Studios team}}`,
      },
    ],
  },
  {
    key: 'civic',
    name: 'Government & cultural institutions',
    description: 'Councils, NSW agencies, museums, galleries and festivals.',
    steps: [
      {
        delay_days: 0,
        subject: 'Creative studio for {{company}} campaigns',
        body_text: `Hi {{first_name|there}},

I'm with Human Studios, a creative and brand studio based in Sydney. We make campaign imagery, event and program content, and brand work.

{{personal_line|We'd love to be considered for upcoming campaigns or programs at {{company}}.}}

Is there someone on your marketing or communications team I could meet, or a supplier panel we should register for?

Kind regards,
{{sender_first_name|The Human Studios team}}`,
      },
      {
        delay_days: 6,
        subject: '',
        body_text: `Hi {{first_name|there}},

Following up in case this is better suited to someone else on the team. Happy to send our credentials and recent work.

Kind regards,
{{sender_first_name|The Human Studios team}}`,
      },
    ],
  },
];
