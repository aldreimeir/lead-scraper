// Common first names, used to spot personal inboxes ("sarah@brand.com") and to tell a person's
// name from other capitalised words on a website ("founded by Sarah Lee").
export const FIRST_NAMES = new Set(`
aaron abby abigail adam adrian aidan aisha akira alan alana alessandra alessia alex alexa alexander alexandra alexis
alice alicia alison alistair amanda amara amber amelia amira amy ana anastasia andre andrea andrew andy angela
angelina angus anika anna annabel anne annie anthony antoine anton antonia anya april archie ari aria ariana arianna
arlo arthur ashley astrid audrey aurelia ava bailey barry beatrice bec bella ben benedict benjamin benji bernard beth
bianca blake bob bonnie brad bree brendan brett brian brianna brigitte brodie brooke bruce bruno caitlin callum
cameron camilla candice carl carla carly carmen carolina caroline carolyn casey cassandra cassie catalina catherine
cecilia celeste celine chantelle charles charlie charlotte chelsea chiara chloe chris christian christina christine
christophe christopher claire clara claudia cleo clinton colette colin connor cooper courtney craig cristina daisy
dakota dale damian damien dan dana daniel daniela danielle daphne darcy dario darren dave david dean declan delphine
dennis derek diana dimitri dion dominic dominique don doug duncan dylan eden edie edward edwin eleanor elena eli
elias elise eliza elizabeth ella ellie elliot eloise elsa emil emilia emilie emily emma emmanuel eric erin esme
estelle esther ethan eva eve evelyn evie fabio federica felicity felix fergus finn fiona fleur florence francesca
francesco francois frank frankie fraser frederic freya gabriel gabriella gaia gail gary gemma genevieve geoff george
georgia georgie giorgio giovanni gisele giulia gordon grace graham greg greta guy gwen hamish hannah harley
harlow harper harriet harrison harry harvey hattie hayden hazel heather hector heidi helen helena henri henry holly
hugo ian ilaria imogen indigo ines ingrid irene iris isaac isabel isabella isla isobel ivan ivy jack jackson jacob
jacqueline jacques jade jai jake james jamie jane jared jasmine jason jayden jean jeanne jeff jemima jemma jenna
jennifer jenny jeremy jerome jess jesse jessica jessie jim joan joanna jocelyn jodie joe joel johanna john jon
jonathan jordan jose josephine josh joshua josie joy jules julia julian juliet juliette june justin karen karl
katarina kate katherine kathryn katie katya kayla keira keith kelly kelsey ken kevin kiara kieran kim kirra kirsty
kristen kurt kym lachlan lance lara lars laura lauren lawrence layla leah leila lena leo leon leonie levi lewis
lex lia liam lila lily lina lisa liv livia lloyd lola lorenzo lotte louis louise luca lucas lucia lucinda lucy luisa
luke lulu luna lydia lyla mackenzie macy maddie madeleine madison mae maeve magdalena maggie maisie mara marco marcus
margaux margot maria mariana marie marina mario marisa mark marlo marta martha martin mary mason mathilde matilda
matt matteo matthew maud max maya meg megan melanie melissa mercedes mia michael michel michelle miguel mika mikaela
mike mila miles millie milly milo mimi mira miranda misha mitchell molly monica morgan morris murray nadia
nadine naomi natalie natasha nathan neil nicholas nick nicky nico nicola nicole nigel nina noah noor nora norman
octavia odette olga oliver olivia omar ophelia orla oscar ottilie owen pablo paige paloma paola paris patrick paul
penelope peta pete peter petra phil philippa phillip phoebe pia pierre piper poppy portia priya quinn rachel raj
raphael ray rebecca rebekah remy renee reuben rex rhiannon ricardo richard rick riley rita rob robert roberta rod
roger romain roman romy rory rosa rosalind rose rosie ross roxy roy ruby russell ryan sabine sabrina salma sam
samantha samuel sandra santiago sara sarah sasha saskia scarlett scott sean seb sebastian selena serena shane shani
shaun sienna sigrid silvia simon simone sinead siobhan skye sofia sonia sophia sophie stefan stefania stella steph
stephanie stephen steve stuart suki summer susan susie sylvie tahlia talia tamara tara tatiana taylor teresa terry
tess tessa thea theo theodore thomas tia tiffany tilly tim tobias toby todd tom toni tony trent troy tyler valentin
valentina valeria vanessa vera veronica victoria vince vincent viola violet vivienne wade warren wayne wendy will
william willow xavier yara yasmin yves zac zachary zane zara zelda zita zoe zoey zoë
`.split(/\s+/).filter(Boolean));

export function isKnownFirstName(name) {
return FIRST_NAMES.has(String(name || '').toLowerCase().normalize('NFC'));
}
